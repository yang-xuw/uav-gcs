use super::bridge::{server_instructions, Bridge, Caller, MAX_RESPONSE_BYTES};
use http_body_util::{BodyExt, Full, LengthLimitError, Limited};
use hyper::body::{Body, Bytes};
use hyper::header::{self, HeaderMap, HeaderName, HeaderValue};
use hyper::http::request::Parts;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, ClientJsonRpcMessage, ClientNotification,
    Implementation, ListToolsResult, PaginatedRequestParams, ProtocolVersion, RequestId,
    ServerCapabilities, ServerConfig,
};
use rmcp::service::{RequestContext, RoleServer};
use rmcp::transport::streamable_http_server::{
    session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
};
use rmcp::{ErrorData, ServerHandler};
use std::borrow::Cow;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::task::JoinSet;

pub(super) const ENDPOINT_PATH: &str = "/mcp";
const MAX_CONNECTIONS: usize = 16;
const MAX_REQUEST_BYTES: usize = 128 * 1024;
const HEADER_TIMEOUT: Duration = Duration::from_secs(5);
const BODY_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECTION_TIMEOUT: Duration = Duration::from_secs(150);

struct ProtocolHandler(Arc<Bridge>);

impl ServerHandler for ProtocolHandler {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("uav-gcs", env!("CARGO_PKG_VERSION")))
            .with_instructions(server_instructions())
    }

    fn supported_protocol_versions(&self) -> Cow<'static, [ProtocolVersion]> {
        const SUPPORTED: &[ProtocolVersion] = &[
            ProtocolVersion::V_2025_03_26,
            ProtocolVersion::V_2025_06_18,
            ProtocolVersion::V_2025_11_25,
            ProtocolVersion::V_2026_07_28,
        ];
        Cow::Borrowed(SUPPORTED)
    }

    async fn list_tools(
        &self,
        request: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        if request.is_some_and(|params| params.cursor.is_some()) {
            return Err(ErrorData::invalid_params(
                "The MCP tool catalog has one page.",
                None,
            ));
        }
        let caller = caller(&context)?;
        let tools = self
            .0
            .list_tools(&caller.id)
            .map_err(|error| ErrorData::invalid_request(error, None))?;
        Ok(ListToolsResult::with_all_items(tools))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let caller = caller(&context)?;
        let response = self
            .0
            .dispatch(
                &caller.id,
                context.id.clone(),
                request.name.into_owned(),
                request.arguments.unwrap_or_default(),
            )
            .await
            .map_err(|error| ErrorData::invalid_params(error, None))?;
        Ok(CallToolResponse::Complete(response))
    }
}

fn caller(context: &RequestContext<RoleServer>) -> Result<&Caller, ErrorData> {
    context
        .extensions
        .get::<Parts>()
        .and_then(|parts| parts.extensions.get::<Caller>())
        .ok_or_else(|| ErrorData::invalid_request("MCP client authentication is required.", None))
}

struct LocalHttp {
    authority: HeaderValue,
    bridge: Arc<Bridge>,
    transport: StreamableHttpService<ProtocolHandler, LocalSessionManager>,
}

impl LocalHttp {
    fn new(authority: String, bridge: Arc<Bridge>) -> Self {
        let config = StreamableHttpServerConfig::default()
            .with_allowed_hosts([authority.clone()])
            .enforce_origin_validation()
            .with_legacy_session_mode(false)
            .with_json_response(true)
            .with_max_request_body_bytes(MAX_REQUEST_BYTES)
            .with_cancellation_token(bridge.stopped.clone());
        let factory_bridge = bridge.clone();
        let transport = StreamableHttpService::new(
            move || Ok(ProtocolHandler(factory_bridge.clone())),
            Arc::new(LocalSessionManager::default()),
            config,
        );
        Self {
            authority: authority.parse().expect("valid loopback authority"),
            bridge,
            transport,
        }
    }

    async fn handle<B>(&self, mut request: Request<B>) -> Response<Full<Bytes>>
    where
        B: Body<Data = Bytes> + Send + 'static,
        B::Error: std::error::Error + Send + Sync + 'static,
    {
        if request.uri().authority().is_some()
            || only_header(request.headers(), header::HOST) != Some(&self.authority)
            || request.headers().contains_key(header::ORIGIN)
        {
            return text(StatusCode::FORBIDDEN, "MCP host or origin is not allowed.");
        }
        if request.uri().path() != ENDPOINT_PATH || request.uri().query().is_some() {
            return text(StatusCode::NOT_FOUND, "MCP endpoint not found.");
        }
        let Some(caller) =
            authorization(request.headers()).and_then(|token| self.bridge.authenticate(token))
        else {
            return unauthorized();
        };
        if request.method() != Method::POST {
            let mut response = text(
                StatusCode::METHOD_NOT_ALLOWED,
                "This MCP endpoint accepts POST requests.",
            );
            response
                .headers_mut()
                .insert(header::ALLOW, HeaderValue::from_static("POST"));
            return response;
        }
        if request
            .headers()
            .get_all("mcp-protocol-version")
            .iter()
            .count()
            > 1
        {
            return text(
                StatusCode::BAD_REQUEST,
                "Send one MCP protocol version header.",
            );
        }
        let _ = request.headers_mut().remove(header::AUTHORIZATION);
        request.extensions_mut().insert(caller.clone());
        tokio::select! {
            biased;
            _ = caller.revoked.cancelled() => unauthorized(),
            response = self.handle_post(request, &caller.id) => response,
        }
    }

    async fn handle_post<B>(&self, request: Request<B>, client_id: &str) -> Response<Full<Bytes>>
    where
        B: Body<Data = Bytes> + Send + 'static,
        B::Error: std::error::Error + Send + Sync + 'static,
    {
        let (parts, body) = request.into_parts();
        let body = match tokio::time::timeout(
            BODY_TIMEOUT,
            Limited::new(body, MAX_REQUEST_BYTES).collect(),
        )
        .await
        {
            Ok(Ok(body)) => body.to_bytes(),
            Ok(Err(error)) if error.is::<LengthLimitError>() => {
                return text(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "The MCP request exceeds the body size limit.",
                );
            }
            Ok(Err(_)) => {
                return text(
                    StatusCode::BAD_REQUEST,
                    "The MCP request body could not be read.",
                )
            }
            Err(_) => {
                return text(
                    StatusCode::REQUEST_TIMEOUT,
                    "The MCP request body timed out.",
                )
            }
        };
        // rmcp accepts notifications in stateless mode without a handler. Apply a
        // cancellation only when the transport accepted it, within this credential.
        let cancelled = cancelled_id(&body);
        let response = self
            .transport
            .handle(Request::from_parts(parts, Full::new(body)))
            .await;
        if response.status() == StatusCode::ACCEPTED {
            if let Some(id) = cancelled {
                self.bridge.cancel(client_id, &id);
            }
        }
        let (mut parts, body) = response.into_parts();
        let Ok(body) = Limited::new(body, MAX_RESPONSE_BYTES).collect().await else {
            return text(
                StatusCode::INTERNAL_SERVER_ERROR,
                "The MCP response exceeds the body size limit.",
            );
        };
        parts
            .headers
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        Response::from_parts(parts, Full::new(body.to_bytes()))
    }
}

fn cancelled_id(body: &[u8]) -> Option<RequestId> {
    let ClientJsonRpcMessage::Notification(message) = serde_json::from_slice(body).ok()? else {
        return None;
    };
    match message.notification {
        ClientNotification::CancelledNotification(notification) => notification.params.request_id,
        _ => None,
    }
}

fn only_header(headers: &HeaderMap, name: HeaderName) -> Option<&HeaderValue> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?;
    values.next().is_none().then_some(value)
}

fn authorization(headers: &HeaderMap) -> Option<&str> {
    let header = only_header(headers, header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = header.split_once(' ')?;
    scheme.eq_ignore_ascii_case("bearer").then_some(token)
}

fn unauthorized() -> Response<Full<Bytes>> {
    let mut response = text(
        StatusCode::UNAUTHORIZED,
        "A valid MCP bearer credential is required.",
    );
    response
        .headers_mut()
        .insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
    response
}

fn text(status: StatusCode, message: &'static str) -> Response<Full<Bytes>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Full::new(Bytes::from_static(message.as_bytes())))
        .expect("valid response")
}

pub(super) async fn serve(listener: TcpListener, authority: String, bridge: Arc<Bridge>) {
    let http = Arc::new(LocalHttp::new(authority, bridge.clone()));
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = bridge.stopped.cancelled() => break,
            _ = connections.join_next(), if !connections.is_empty() => {},
            accepted = listener.accept() => {
                let Ok((stream, peer)) = accepted else {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                };
                if !peer.ip().is_loopback() || connections.len() >= MAX_CONNECTIONS {
                    continue;
                }
                let http = http.clone();
                connections.spawn(async move {
                    let service = service_fn(|request| async {
                        Ok::<_, Infallible>(http.handle(request).await)
                    });
                    let connection = http1::Builder::new()
                        .timer(TokioTimer::new())
                        .header_read_timeout(HEADER_TIMEOUT)
                        .max_headers(48)
                        .max_buf_size(24 * 1024)
                        .serve_connection(TokioIo::new(stream), service);
                    let _ = tokio::time::timeout(CONNECTION_TIMEOUT, connection).await;
                });
            }
        }
    }
}

#[cfg(test)]
#[path = "../../../test/rust/automation/http.rs"]
mod tests;
