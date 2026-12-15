use super::browser_download::DownloadConnection;
use super::chat::{WireMessage, MAX_MESSAGE_BODY};
use super::manifest::MAX_MANIFEST_BYTES;
use super::transfer::{Offer, Phase, Upload, UploadError};
use super::{valid_id, TransferService, IDLE_TIMEOUT};
use futures_util::{Stream, StreamExt};
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full, Limited, StreamBody};
use hyper::body::{Bytes, Frame, Incoming};
use hyper::client::conn::http1 as client;
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::http::request::Builder;
use hyper::server::conn::http1 as server;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::convert::Infallible;
use std::io;
use std::net::{SocketAddr, SocketAddrV4};
use std::sync::Arc;
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::task::{JoinHandle, JoinSet};
use tokio_util::sync::CancellationToken;

const PROTOCOL_HEADER: &str = "x-uav-gcs-transfer";
pub(super) const DIGEST_HEADER: &str = "x-content-sha256";
pub(super) const BODY_CHUNK: usize = 64 * 1024;
const CONTROL_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const MAX_CONNECTIONS: usize = 32;
const MAX_REPLY_BYTES: usize = 16 * 1024;

pub(super) type Body = UnsyncBoxBody<Bytes, io::Error>;

pub(super) fn bytes_body(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into())
        .map_err(|error| match error {})
        .boxed_unsync()
}

pub(super) fn stream_body(stream: impl Stream<Item = io::Result<Bytes>> + Send + 'static) -> Body {
    frame_body(stream.map(|chunk| chunk.map(Frame::data)))
}

/// A body of data frames that may end with a trailers frame.
pub(super) fn frame_body(
    stream: impl Stream<Item = io::Result<Frame<Bytes>>> + Send + 'static,
) -> Body {
    StreamBody::new(stream).boxed_unsync()
}

/// A lowercase SHA-256 from a digest header or trailer.
pub(super) fn parse_digest(value: &HeaderValue) -> Option<String> {
    value
        .to_str()
        .ok()
        .filter(|value| value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .map(str::to_ascii_lowercase)
}

/// Whether a request declares the digest as a trailer after its body.
fn declares_digest_trailer(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::TRAILER)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|names| names.split(','))
        .any(|name| name.trim().eq_ignore_ascii_case(DIGEST_HEADER))
}

pub(super) fn request(target: SocketAddrV4, method: Method, path: &str) -> Builder {
    Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, target.to_string())
        .header(header::CONNECTION, "close")
        .header(PROTOCOL_HEADER, "1")
}

pub(super) struct Reply {
    pub code: StatusCode,
    pub body: Bytes,
}

pub(super) async fn short_call(
    target: SocketAddrV4,
    request: Request<Body>,
) -> Result<Reply, String> {
    tokio::time::timeout(CONTROL_TIMEOUT, call(target, request))
        .await
        .map_err(|_| "The receiver did not respond.".to_owned())?
}

pub(super) async fn call(target: SocketAddrV4, request: Request<Body>) -> Result<Reply, String> {
    let stream = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(target))
        .await
        .map_err(|_| format!("Could not connect to {target} in time."))?
        .map_err(|error| format!("Could not connect to {target}: {error}"))?;
    let (mut sender, connection) = client::handshake(TokioIo::new(stream))
        .await
        .map_err(|error| error.to_string())?;
    let _driver = AbortOnDrop(tokio::spawn(async move {
        let _ = connection.await;
    }));
    let response = sender
        .send_request(request)
        .await
        .map_err(|error| format!("Connection to {target}: {error}"))?;
    let code = response.status();
    let body = tokio::time::timeout(
        IDLE_TIMEOUT,
        Limited::new(response.into_body(), MAX_REPLY_BYTES).collect(),
    )
    .await
    .map_err(|_| "The receiver's response timed out.".to_owned())?
    .map_err(|_| "The receiver returned an incomplete or oversized response.".to_owned())?
    .to_bytes();
    Ok(Reply { code, body })
}

struct AbortOnDrop(JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub(super) async fn serve(
    listener: TcpListener,
    service: Arc<TransferService>,
    stop: CancellationToken,
) {
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = stop.cancelled() => break,
            _ = connections.join_next(), if !connections.is_empty() => {},
            accepted = listener.accept() => {
                let Ok((stream, SocketAddr::V4(peer))) = accepted else {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    continue;
                };
                let Ok(SocketAddr::V4(local)) = stream.local_addr() else { continue; };
                if connections.len() >= MAX_CONNECTIONS || !service.permits(*local.ip(), *peer.ip()) {
                    continue;
                }
                let service = service.clone();
                connections.spawn(async move {
                    let download = DownloadConnection::default();
                    let http = service_fn(|request| async {
                        Ok::<_, Infallible>(handle(&service, local, peer, request, &download).await)
                    });
                    let connection = server::Builder::new()
                        .keep_alive(false).max_headers(24).max_buf_size(24 * 1024)
                        .timer(TokioTimer::new()).header_read_timeout(CONTROL_TIMEOUT)
                        .serve_connection(TokioIo::new(stream), http);
                    let finished = tokio::select! {
                        result = connection => result.is_ok(),
                        _ = download.cancelled() => false,
                    };
                    download.finish(finished);
                });
            }
        }
    }
}

async fn handle(
    service: &Arc<TransferService>,
    local: SocketAddrV4,
    peer: SocketAddrV4,
    request: Request<Incoming>,
    download: &DownloadConnection,
) -> Response<Body> {
    let (headers, body) = request.into_parts();
    let host = local.to_string();
    if headers.uri.authority().is_some()
        || headers
            .headers
            .get(header::HOST)
            .and_then(|header| header.to_str().ok())
            != Some(host.as_str())
    {
        return text(
            StatusCode::BAD_REQUEST,
            "Use the receiver's LAN IP address and port.",
        );
    }
    let path = headers.uri.path();
    if headers.method == Method::GET {
        if let Some(token) = path
            .strip_prefix("/download/")
            .filter(|token| valid_id(token))
        {
            return match service.download(token, *local.ip()) {
                Some(share) => share.response(service, *peer.ip(), download).await,
                None => text(
                    StatusCode::NOT_FOUND,
                    "This download link has expired or was stopped.",
                ),
            };
        }
    }
    if headers.headers.contains_key(header::ORIGIN)
        || headers
            .headers
            .get(PROTOCOL_HEADER)
            .and_then(|value| value.to_str().ok())
            != Some("1")
    {
        return text(StatusCode::NOT_FOUND, "Unknown LAN transfer endpoint.");
    }
    if path == "/v1/identity" && headers.method == Method::GET {
        if !service.receiving() {
            return text(
                StatusCode::SERVICE_UNAVAILABLE,
                "This device has disabled receiving.",
            );
        }
        return json(&service.identity());
    }
    if path == "/v1/messages" && headers.method == Method::POST {
        let data = match read_body(body, MAX_MESSAGE_BODY).await {
            Ok(data) => data,
            Err(BodyError::TooLarge) => {
                return text(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "The message is too large or incomplete.",
                )
            }
            Err(BodyError::Timeout) => {
                return text(StatusCode::REQUEST_TIMEOUT, "The message timed out.")
            }
        };
        let Ok(message) = serde_json::from_slice::<WireMessage>(&data) else {
            return text(StatusCode::BAD_REQUEST, "Invalid message.");
        };
        return match service.receive_message(*peer.ip(), message) {
            Ok(()) => text(StatusCode::ACCEPTED, ""),
            Err((status, message)) => text(status, message),
        };
    }
    if path == "/v1/offers" && headers.method == Method::POST {
        if !service.receiving() {
            return text(
                StatusCode::SERVICE_UNAVAILABLE,
                "This device has disabled receiving.",
            );
        }
        let data = match read_body(body, MAX_MANIFEST_BYTES).await {
            Ok(data) => data,
            Err(BodyError::TooLarge) => {
                return text(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "The file list is too large or incomplete.",
                )
            }
            Err(BodyError::Timeout) => {
                return text(StatusCode::REQUEST_TIMEOUT, "The file list timed out.")
            }
        };
        let Ok(offer) = serde_json::from_slice::<Offer>(&data) else {
            return text(StatusCode::BAD_REQUEST, "Invalid transfer request.");
        };
        return match service.submit_offer(*peer.ip(), offer) {
            Ok(()) => text(StatusCode::ACCEPTED, ""),
            Err((status, message)) => text(status, message),
        };
    }

    let Some(rest) = path.strip_prefix("/v1/offers/") else {
        return text(StatusCode::NOT_FOUND, "Unknown LAN transfer endpoint.");
    };
    let (id, file) = rest
        .split_once("/files/")
        .map_or((rest, None), |(id, file)| (id, Some(file)));
    let Some(transfer) = service.incoming(id).filter(|item| item.peer == *peer.ip()) else {
        return text(StatusCode::NOT_FOUND, "This transfer request has ended.");
    };

    match (headers.method, file) {
        (Method::GET, None) => json(&transfer.decision()),
        (Method::DELETE, None) => {
            if transfer.cancel(Phase::Cancelled) {
                service.changed();
            }
            text(StatusCode::NO_CONTENT, "")
        }
        (Method::PUT, Some(index)) => {
            let length = headers
                .headers
                .get(header::CONTENT_LENGTH)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<u64>().ok());
            let token = headers
                .headers
                .get(header::AUTHORIZATION)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.strip_prefix("Bearer "));
            // Older senders put the digest in a header before a Content-Length body; newer ones
            // send a chunked body and declare the digest as its trailer.
            let digest = match headers.headers.get(DIGEST_HEADER) {
                Some(value) => parse_digest(value).map(Some),
                None => declares_digest_trailer(&headers.headers).then_some(None),
            };
            let (Some(token), Some(digest), Ok(index)) = (token, digest, index.parse::<usize>())
            else {
                return text(
                    StatusCode::BAD_REQUEST,
                    "Invalid upload headers or file index.",
                );
            };
            let upload = Upload {
                token: token.to_owned(),
                digest,
                length,
                body,
            };
            match transfer.upload(service, index, upload).await {
                Ok(()) => text(StatusCode::NO_CONTENT, ""),
                Err(error) => upload_error(error),
            }
        }
        _ => text(StatusCode::NOT_FOUND, "Unknown LAN transfer endpoint."),
    }
}

enum BodyError {
    TooLarge,
    Timeout,
}

async fn read_body(body: Incoming, limit: usize) -> Result<Bytes, BodyError> {
    match tokio::time::timeout(CONTROL_TIMEOUT, Limited::new(body, limit).collect()).await {
        Ok(Ok(data)) => Ok(data.to_bytes()),
        Ok(Err(_)) => Err(BodyError::TooLarge),
        Err(_) => Err(BodyError::Timeout),
    }
}

fn json(value: &impl serde::Serialize) -> Response<Body> {
    Response::builder()
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CACHE_CONTROL, "no-store")
        .body(bytes_body(
            serde_json::to_vec(value).expect("serializable response"),
        ))
        .expect("valid JSON response")
}

fn upload_error(error: UploadError) -> Response<Body> {
    let status = match error {
        UploadError::Busy => StatusCode::CONFLICT,
        UploadError::NotAccepted => StatusCode::FORBIDDEN,
        UploadError::InvalidFile => StatusCode::BAD_REQUEST,
        UploadError::Checksum => StatusCode::UNPROCESSABLE_ENTITY,
        UploadError::Interrupted => StatusCode::REQUEST_TIMEOUT,
        UploadError::Disk(_) => {
            return text(
                StatusCode::INSUFFICIENT_STORAGE,
                "The receiver could not save the file. Check available space and permissions.",
            )
        }
    };
    text(status, error.to_string())
}

pub(super) fn text(status: StatusCode, bytes: impl Into<Bytes>) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(bytes_body(bytes))
        .expect("valid response")
}
