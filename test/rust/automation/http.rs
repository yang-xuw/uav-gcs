use super::*;
use crate::automation::bridge::{
    register_catalog, BridgeEvent, GrantedClient, Scope, ToolCall, MAX_RESULT_BYTES,
};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc::{self, UnboundedReceiver};

const AUTHORITY: &str = "127.0.0.1:48777";

fn bridge() -> (Arc<Bridge>, UnboundedReceiver<BridgeEvent>) {
    bridge_with_grants(None)
}

fn bridge_with_grants(
    grants_file: Option<PathBuf>,
) -> (Arc<Bridge>, UnboundedReceiver<BridgeEvent>) {
    let catalog = register_catalog(serde_json::from_value(json!([
        {"name":"workspace_status", "description":"Read workspace state", "scope":"workspace", "inputSchema":{"type":"object"}},
        {"name":"data_read", "description":"Read a record", "scope":"data", "inputSchema":{"type":"object"},
         "annotations":{"readOnlyHint":true, "openWorldHint":false}},
        {"name":"task_status", "description":"Read a client's task state", "inputSchema":{"type":"object"}},
    ])).unwrap()).unwrap();
    let (sender, events) = mpsc::unbounded_channel();
    (
        Arc::new(
            Bridge::new(catalog, grants_file, move |event| {
                sender.send(event).map_err(|error| error.to_string())
            })
            .unwrap(),
        ),
        events,
    )
}

fn grant(bridge: &Bridge, name: &str, scope: Scope) -> GrantedClient {
    bridge.grant(name.into(), vec![scope]).unwrap()
}

struct GrantDirectory(PathBuf);

impl GrantDirectory {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "uav-gcs-grants-{}",
            crate::automation::random_hex::<16>().unwrap()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for GrantDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn grants_survive_restart_and_revocations_survive_the_next_restart() {
    let directory = GrantDirectory::new();
    let grants_path = directory.0.join("grants");
    let (first, _) = bridge_with_grants(Some(grants_path.clone()));
    let client = first
        .grant("Persistent client".into(), vec![Scope::Data])
        .unwrap();
    assert!(!fs::read_to_string(&grants_path)
        .unwrap()
        .contains(&client.token));
    first.stop();
    assert!(first.authenticate(&client.token).is_none());

    let (restarted, _) = bridge_with_grants(Some(grants_path.clone()));
    let caller = restarted.authenticate(&client.token).unwrap();
    assert_eq!(caller.id, client.client.id);
    let tools = restarted.list_tools(&caller.id).unwrap();
    assert!(tools.iter().any(|tool| tool.name == "data_read"));
    assert!(!tools.iter().any(|tool| tool.name == "workspace_status"));
    restarted.revoke(&caller.id).unwrap();
    let (after_revocation, _) = bridge_with_grants(Some(grants_path));
    assert!(after_revocation.authenticate(&client.token).is_none());
}

#[test]
fn grants_with_every_earlier_scope_receive_new_scopes_once() {
    let directory = GrantDirectory::new();
    let grants_path = directory.0.join("grants");
    let legacy = |id: &str, scopes: Value| {
        json!({
            "client": {"id": id, "name": id, "scopes": scopes, "directories": ["/logs"], "revision": 2},
            "key_hash": vec![0; 32],
            "directories": [{"chosen": "/logs", "canonical": "/logs"}],
        })
    };
    let all = json!([
        "workspace",
        "data",
        "connection",
        "device_read",
        "device_maintenance"
    ]);
    fs::write(
        &grants_path,
        json!([legacy("full", all), legacy("reader", json!(["data"]))]).to_string(),
    )
    .unwrap();

    let (bridge, _) = bridge_with_grants(Some(grants_path.clone()));
    let scopes = |bridge: &Bridge| {
        let (clients, _) = bridge.access_status();
        serde_json::to_value(clients).unwrap()
    };
    let upgraded = scopes(&bridge);
    assert_eq!(
        upgraded[0]["scopes"],
        json!([
            "workspace",
            "data",
            "connection",
            "device_read",
            "device_maintenance",
            "lan_transfer",
            "access"
        ])
    );
    assert_eq!(upgraded[1]["scopes"], json!(["data"]));
    assert!(upgraded[0].get("directories").is_none());

    bridge
        .update_client("full", 2, "full".into(), vec![Scope::Data])
        .unwrap();
    bridge.stop();
    let (restarted, _) = bridge_with_grants(Some(grants_path));
    assert_eq!(scopes(&restarted)[0]["scopes"], json!(["data"]));
}

fn post(token: Option<&str>, body: Value) -> Request<Full<Bytes>> {
    let mut request = Request::post(ENDPOINT_PATH)
        .header(header::HOST, AUTHORITY)
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header(header::CONTENT_TYPE, "application/json")
        .header("mcp-protocol-version", "2025-11-25");
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    request
        .body(Full::new(Bytes::from(body.to_string())))
        .unwrap()
}

async fn response_json(response: Response<Full<Bytes>>) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    serde_json::from_slice(&response.into_body().collect().await.unwrap().to_bytes()).unwrap()
}

async fn request_permissions(http: &LocalHttp, grant: &GrantedClient, arguments: Value) -> Value {
    response_json(
        http.handle(post(
            Some(&grant.token),
            json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "client_request_permissions", "arguments": arguments}
            }),
        ))
        .await,
    )
    .await
}

#[tokio::test]
async fn a_credential_requests_its_own_permissions_and_the_desktop_decides() {
    let (bridge, mut events) = bridge();
    let requester = grant(&bridge, "Requester", Scope::Workspace);
    let other = grant(&bridge, "Other", Scope::Workspace);
    let http = LocalHttp::new(AUTHORITY.into(), bridge.clone());
    let current = request_permissions(&http, &requester, json!({})).await;
    assert_eq!(
        current["result"]["structuredContent"]["request"],
        Value::Null
    );
    let unexpected_client = request_permissions(
        &http,
        &requester,
        json!({"clientId": other.client.id, "scopes": ["data"]}),
    )
    .await;
    assert!(unexpected_client.get("error").is_some());

    let args = json!({"scopes": ["workspace", "data"], "reason": "Analyze a log"});
    let result = request_permissions(&http, &requester, args.clone()).await;
    let request = &result["result"]["structuredContent"]["request"];
    assert_eq!(request["state"], "pending");
    assert_eq!(request["clientId"], requester.client.id);
    let id = request["id"].as_str().unwrap();
    assert!(
        matches!(next_event(&mut events).await, BridgeEvent::PermissionRequested(name) if name == "Requester")
    );
    let duplicate = request_permissions(&http, &requester, args).await;
    assert_eq!(
        duplicate["result"]["structuredContent"]["request"]["id"],
        id
    );
    assert!(events.try_recv().is_err());
    assert!(request_permissions(&http, &other, json!({"requestId": id}))
        .await
        .get("error")
        .is_some());
    assert!(request_permissions(
        &http,
        &requester,
        json!({"requestId": id, "approved": true})
    )
    .await
    .get("error")
    .is_some());
    assert!(!bridge
        .list_tools(&requester.client.id)
        .unwrap()
        .iter()
        .any(|tool| tool.name == "data_read"));

    bridge.decide_permission_request(id, true).unwrap();
    let approved = request_permissions(&http, &requester, json!({"requestId": id})).await;
    let approved = &approved["result"]["structuredContent"];
    assert_eq!(approved["request"]["state"], "approved");
    assert_eq!(approved["client"]["id"], requester.client.id);
    assert_eq!(approved["client"]["scopes"], json!(["workspace", "data"]));
    assert_eq!(approved["client"]["revision"], 1);
    assert!(bridge
        .list_tools(&requester.client.id)
        .unwrap()
        .iter()
        .any(|tool| tool.name == "data_read"));
    assert!(!bridge
        .list_tools(&other.client.id)
        .unwrap()
        .iter()
        .any(|tool| tool.name == "data_read"));

    let result = request_permissions(&http, &requester, json!({"scopes": []})).await;
    let denied_id = result["result"]["structuredContent"]["request"]["id"]
        .as_str()
        .unwrap();
    bridge.decide_permission_request(denied_id, false).unwrap();
    let denied = request_permissions(&http, &requester, json!({"requestId": denied_id})).await;
    assert_eq!(
        denied["result"]["structuredContent"]["request"]["state"],
        "denied"
    );
    assert_eq!(
        denied["result"]["structuredContent"]["client"]["scopes"],
        json!(["workspace", "data"])
    );
}

#[tokio::test]
async fn reducing_permissions_keeps_the_bearer_credential_and_supersedes_pending_requests() {
    let directory = GrantDirectory::new();
    let grants_path = directory.0.join("grants");
    let (bridge, mut events) = bridge_with_grants(Some(grants_path.clone()));
    let client = bridge.grant("Original".into(), vec![Scope::Data]).unwrap();
    let http = Arc::new(LocalHttp::new(AUTHORITY.into(), bridge.clone()));
    let proposal =
        request_permissions(&http, &client, json!({"scopes": ["data", "workspace"]})).await;
    let proposal_id = proposal["result"]["structuredContent"]["request"]["id"]
        .as_str()
        .unwrap();
    assert!(matches!(
        next_event(&mut events).await,
        BridgeEvent::PermissionRequested(_)
    ));
    let call = tokio::spawn({
        let http = http.clone();
        let request = post(
            Some(&client.token),
            json!({
                "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "data_read"}
            }),
        );
        async move { http.handle(request).await }
    });
    let original_call = get_call(&mut events).await;
    bridge
        .update_client(&client.client.id, 0, "Renamed".into(), vec![])
        .unwrap();
    assert!(
        matches!(next_event(&mut events).await, BridgeEvent::ClientAccessReduced(id) if id == client.client.id)
    );
    assert_eq!(call.await.unwrap().status(), StatusCode::UNAUTHORIZED);
    bridge.finish(&original_call.id, Some(json!({"test": "late"})), None);
    assert!(bridge.decide_permission_request(proposal_id, true).is_err());
    assert!(bridge
        .update_client(&client.client.id, 0, "Stale".into(), vec![Scope::Data])
        .is_err());
    let result = request_permissions(&http, &client, json!({"requestId": proposal_id})).await;
    assert_eq!(
        result["result"]["structuredContent"]["request"]["state"],
        "superseded"
    );
    assert_eq!(
        result["result"]["structuredContent"]["client"]["name"],
        "Renamed"
    );

    bridge.stop();
    let (restarted, _) = bridge_with_grants(Some(grants_path));
    let caller = restarted.authenticate(&client.token).unwrap();
    assert_eq!(caller.id, client.client.id);
    let after_restart = restarted.list_tools(&caller.id).unwrap();
    assert!(after_restart
        .iter()
        .any(|tool| tool.name == "client_request_permissions"));
    assert!(!after_restart.iter().any(|tool| tool.name == "data_read"));
    let (stored, requests) = restarted.access_status();
    let stored = serde_json::to_value(stored).unwrap();
    assert_eq!(stored[0]["name"], "Renamed");
    assert_eq!(stored[0]["revision"], 1);
    assert!(requests.is_empty());
}

async fn call(http: &LocalHttp, grant: &GrantedClient, name: &str, arguments: Value) -> Value {
    response_json(
        http.handle(post(
            Some(&grant.token),
            json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": name, "arguments": arguments}
            }),
        ))
        .await,
    )
    .await
}

#[tokio::test]
async fn an_access_client_manages_credentials_and_decides_requests() {
    let (bridge, mut events) = bridge();
    let admin = grant(&bridge, "Admin", Scope::Access);
    let reader = grant(&bridge, "Reader", Scope::Data);
    let http = LocalHttp::new(AUTHORITY.into(), bridge.clone());

    let listed = response_json(
        http.handle(post(
            Some(&admin.token),
            json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
        ))
        .await,
    )
    .await;
    let tools = listed["result"]["tools"].as_array().unwrap();
    let list_tool = tools
        .iter()
        .find(|tool| tool["name"] == "access_client_list")
        .unwrap();
    assert_eq!(list_tool["annotations"]["readOnlyHint"], true);
    assert!(!tools.iter().any(|tool| tool["name"] == "data_read"));
    assert!(call(&http, &reader, "access_client_list", json!({}))
        .await
        .get("error")
        .is_some());

    let created = call(
        &http,
        &admin,
        "access_client_create",
        json!({"name": "Helper"}),
    )
    .await;
    let created = &created["result"]["structuredContent"];
    assert_eq!(created["client"]["scopes"].as_array().unwrap().len(), 7);
    let helper_token = created["token"].as_str().unwrap();
    let helper_id = created["client"]["id"].as_str().unwrap().to_owned();
    assert!(bridge.authenticate(helper_token).is_some());
    assert!(matches!(
        next_event(&mut events).await,
        BridgeEvent::AccessChanged
    ));

    let updated = call(
        &http,
        &admin,
        "access_client_update",
        json!({"clientId": helper_id, "scopes": ["data"]}),
    )
    .await;
    assert_eq!(
        updated["result"]["structuredContent"]["client"]["scopes"],
        json!(["data"])
    );

    let request =
        request_permissions(&http, &reader, json!({"scopes": ["data", "workspace"]})).await;
    let request_id = request["result"]["structuredContent"]["request"]["id"].clone();
    let decided = call(
        &http,
        &admin,
        "access_request_decide",
        json!({"requestId": request_id, "approved": true}),
    )
    .await;
    assert_eq!(decided["result"]["structuredContent"]["approved"], true);
    assert!(bridge
        .list_tools(&reader.client.id)
        .unwrap()
        .iter()
        .any(|tool| tool.name == "workspace_status"));

    let revoked = call(
        &http,
        &admin,
        "access_client_revoke",
        json!({"clientId": helper_id}),
    )
    .await;
    assert_eq!(revoked["result"]["structuredContent"]["revoked"], true);
    assert!(bridge.authenticate(helper_token).is_none());
    let missing = call(
        &http,
        &admin,
        "access_client_revoke",
        json!({"clientId": helper_id}),
    )
    .await;
    assert_eq!(missing["result"]["isError"], true);
}

async fn get_call(events: &mut UnboundedReceiver<BridgeEvent>) -> ToolCall {
    match next_event(events).await {
        BridgeEvent::ToolCall(call) => call,
        _ => panic!("The main window should receive a tool call"),
    }
}

async fn next_event(events: &mut UnboundedReceiver<BridgeEvent>) -> BridgeEvent {
    tokio::time::timeout(Duration::from_secs(3), events.recv())
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn authenticates_every_request_and_rejects_ambiguous_hosts_and_browser_origins() {
    let (bridge, _events) = bridge();
    let allowed = grant(&bridge, "desktop", Scope::Workspace);
    let http = LocalHttp::new(AUTHORITY.into(), bridge.clone());
    let body = json!({"jsonrpc":"2.0", "id":1, "method":"tools/list"});
    let invalid = "0".repeat(64);
    for token in [None, Some(invalid.as_str())] {
        let response = http.handle(post(token, body.clone())).await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(response.headers()[header::WWW_AUTHENTICATE], "Bearer");
    }

    for host in [
        "machine.example:48777",
        "localhost:48777",
        "127.0.0.1:48778",
    ] {
        let mut request = post(Some(&allowed.token), body.clone());
        request
            .headers_mut()
            .insert(header::HOST, host.parse().unwrap());
        assert_eq!(http.handle(request).await.status(), StatusCode::FORBIDDEN);
    }
    let mut request = post(Some(&allowed.token), body.clone());
    request
        .headers_mut()
        .append(header::HOST, AUTHORITY.parse().unwrap());
    assert_eq!(http.handle(request).await.status(), StatusCode::FORBIDDEN);

    for origin in ["https://attacker.example", "null", "http://127.0.0.1:48777"] {
        let mut request = post(Some(&allowed.token), body.clone());
        request
            .headers_mut()
            .insert(header::ORIGIN, origin.parse().unwrap());
        assert_eq!(http.handle(request).await.status(), StatusCode::FORBIDDEN);
    }
    let mut request = post(Some(&allowed.token), body.clone());
    request
        .headers_mut()
        .append(header::AUTHORIZATION, "Bearer another".parse().unwrap());
    assert_eq!(
        http.handle(request).await.status(),
        StatusCode::UNAUTHORIZED
    );

    let mut request = post(Some(&allowed.token), body.clone());
    *request.method_mut() = Method::GET;
    assert_eq!(
        http.handle(request).await.status(),
        StatusCode::METHOD_NOT_ALLOWED
    );

    bridge.revoke(&allowed.client.id).unwrap();
    assert_eq!(
        http.handle(post(Some(&allowed.token), body)).await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn supports_current_protocol_metadata_and_rejects_invalid_version_headers() {
    let (bridge, _events) = bridge();
    let client = grant(&bridge, "desktop", Scope::Data);
    let http = LocalHttp::new(AUTHORITY.into(), bridge);
    let mut current = post(
        Some(&client.token),
        json!({
            "jsonrpc":"2.0", "id":1, "method":"tools/list",
            "params":{"_meta":{
                "io.modelcontextprotocol/protocolVersion":"2026-07-28",
                "io.modelcontextprotocol/clientInfo":{"name":"test","version":"1"},
                "io.modelcontextprotocol/clientCapabilities":{}
            }}
        }),
    );
    current
        .headers_mut()
        .insert("mcp-method", HeaderValue::from_static("tools/list"));
    current.headers_mut().insert(
        "mcp-protocol-version",
        HeaderValue::from_static("2026-07-28"),
    );
    let reply = response_json(http.handle(current).await).await;
    assert_eq!(reply["result"]["tools"][0]["name"], "data_read");

    let request = || {
        post(
            Some(&client.token),
            json!({"jsonrpc":"2.0", "id":2, "method":"tools/list"}),
        )
    };
    let mut unsupported = request();
    unsupported.headers_mut().insert(
        "mcp-protocol-version",
        HeaderValue::from_static("2099-01-01"),
    );
    assert_eq!(
        http.handle(unsupported).await.status(),
        StatusCode::BAD_REQUEST
    );
    let mut duplicate = request();
    duplicate.headers_mut().append(
        "mcp-protocol-version",
        HeaderValue::from_static("2025-06-18"),
    );
    assert_eq!(
        http.handle(duplicate).await.status(),
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn every_credential_receives_the_usage_guide() {
    let (bridge, mut events) = bridge();
    let reader = grant(&bridge, "Reader", Scope::Data);
    let http = LocalHttp::new(AUTHORITY.into(), bridge.clone());
    let initialized = response_json(
        http.handle(post(
            Some(&reader.token),
            json!({
                "jsonrpc":"2.0", "id":1, "method":"initialize",
                "params":{"protocolVersion":"2025-11-25", "clientInfo":{"name":"test","version":"1"},"capabilities":{}}
            }),
        ))
        .await,
    )
    .await;
    let instructions = initialized["result"]["instructions"].as_str().unwrap();
    assert!(instructions.starts_with("uav-gcs is a desktop ground control station"));
    assert!(instructions.contains("`guide`"));
    assert!(!instructions.contains("\n## "));
    // Some clients truncate long server instructions.
    assert!(instructions.len() < 2048);

    let guide = response_json(
        http.handle(post(
            Some(&reader.token),
            json!({"jsonrpc":"2.0", "id":2, "method":"tools/call", "params":{"name":"guide", "arguments":{}}}),
        ))
        .await,
    )
    .await;
    let text = guide["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.starts_with(instructions));
    assert!(text.contains("## Hammer actuator tests"));
    assert!(events.try_recv().is_err());
}

#[tokio::test]
async fn negotiates_legacy_versions_and_filters_discovery_and_calls_by_scope() {
    let (bridge, mut events) = bridge();
    let allowed = grant(&bridge, "workspace client", Scope::Workspace);
    let http = Arc::new(LocalHttp::new(AUTHORITY.into(), bridge.clone()));

    for (offered, negotiated) in [
        ("2025-06-18", "2025-06-18"),
        ("2025-11-25", "2025-11-25"),
        ("2099-01-01", "2025-11-25"),
    ] {
        let mut request = post(
            Some(&allowed.token),
            json!({
                "jsonrpc":"2.0", "id":1, "method":"initialize",
                "params":{"protocolVersion":offered, "clientInfo":{"name":"test","version":"1"},"capabilities":{}}
            }),
        );
        request.headers_mut().remove("mcp-protocol-version");
        let result = response_json(http.handle(request).await).await;
        assert_eq!(result["result"]["protocolVersion"], negotiated);
        assert_eq!(result["result"]["serverInfo"]["name"], "uav-gcs");
        assert!(result["result"]["capabilities"]["tools"].is_object());
    }

    let initialized = http
        .handle(post(
            Some(&allowed.token),
            json!({
                "jsonrpc":"2.0", "method":"notifications/initialized"
            }),
        ))
        .await;
    assert_eq!(initialized.status(), StatusCode::ACCEPTED);
    assert!(initialized
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .is_empty());

    let result = response_json(
        http.handle(post(
            Some(&allowed.token),
            json!({
                "jsonrpc":"2.0", "id":2, "method":"tools/list"
            }),
        ))
        .await,
    )
    .await;
    let tools = result["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 4);
    assert_eq!(tools[0]["name"], "workspace_status");
    assert_eq!(tools[1]["name"], "task_status");
    assert_eq!(tools[2]["name"], "guide");
    assert_eq!(tools[3]["name"], "client_request_permissions");
    assert_eq!(tools[0]["inputSchema"], json!({"type":"object"}));

    let withheld = || {
        post(
            Some(&allowed.token),
            json!({
                "jsonrpc":"2.0", "id":3, "method":"tools/call", "params":{"name":"data_read"}
            }),
        )
    };
    let response = response_json(http.handle(withheld()).await).await;
    assert_eq!(response["error"]["code"], -32602);
    assert!(events.try_recv().is_err());

    let invalid_args = post(
        Some(&allowed.token),
        json!({
            "jsonrpc":"2.0", "id":4, "method":"tools/call", "params":{"name":"workspace_status", "arguments":[1]}
        }),
    );
    let response = http.handle(invalid_args).await;
    assert!(
        response.status().is_client_error() || response_json(response).await.get("error").is_some()
    );
    assert!(events.try_recv().is_err());

    let request = post(
        Some(&allowed.token),
        json!({
            "jsonrpc":"2.0", "id":5, "method":"tools/call", "params":{"name":"workspace_status", "arguments":{"tab":"logs"}}
        }),
    );
    let call = tokio::spawn({
        let http = http.clone();
        async move { http.handle(request).await }
    });
    let event = get_call(&mut events).await;
    assert_eq!(event.name, "workspace_status");
    assert_eq!(event.client_id, allowed.client.id);
    assert_eq!(event.client_name, "workspace client");
    assert_eq!(event.arguments["tab"], "logs");
    bridge.finish(&event.id, Some(json!({"tab":"logs"})), None);
    let result = response_json(call.await.unwrap()).await;
    assert_eq!(result["id"], 5);
    assert_eq!(result["result"]["structuredContent"], json!({"tab":"logs"}));
    assert_eq!(result["result"]["content"][0]["type"], "text");
    assert!(!result.to_string().contains(&allowed.token));
}

#[tokio::test]
async fn cancellation_is_scoped_to_the_credential_and_late_completions_are_ignored() {
    let (bridge, mut events) = bridge();
    let client = grant(&bridge, "caller", Scope::Data);
    let other = grant(&bridge, "another client", Scope::Workspace);
    let http = Arc::new(LocalHttp::new(AUTHORITY.into(), bridge.clone()));
    let request = post(
        Some(&client.token),
        json!({
            "jsonrpc":"2.0", "id":"work", "method":"tools/call", "params":{"name":"data_read"}
        }),
    );
    let call = tokio::spawn({
        let http = http.clone();
        async move { http.handle(request).await }
    });
    let event = get_call(&mut events).await;
    let cancelled =
        json!({"jsonrpc":"2.0", "method":"notifications/cancelled", "params":{"requestId":"work"}});

    assert_eq!(
        http.handle(post(Some(&other.token), cancelled.clone()))
            .await
            .status(),
        StatusCode::ACCEPTED
    );
    assert!(events.try_recv().is_err());
    assert_eq!(
        http.handle(post(Some(&client.token), cancelled))
            .await
            .status(),
        StatusCode::ACCEPTED
    );
    assert!(
        matches!(next_event(&mut events).await, BridgeEvent::CallCancelled(id) if id == event.id)
    );
    let result = response_json(call.await.unwrap()).await;
    assert_eq!(result["result"]["isError"], true);
    bridge.finish(&event.id, Some(json!("late")), None);
    assert!(events.try_recv().is_err());
}

#[tokio::test]
async fn reports_bounded_buffers_and_terminates_pending_calls_on_revocation() {
    let (bridge, mut events) = bridge();
    let client = grant(&bridge, "caller", Scope::Data);
    let http = Arc::new(LocalHttp::new(AUTHORITY.into(), bridge.clone()));
    let oversized = post(
        Some(&client.token),
        json!({"content":"x".repeat(MAX_REQUEST_BYTES)}),
    );
    assert_eq!(
        http.handle(oversized).await.status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );

    let request = || {
        post(
            Some(&client.token),
            json!({
                "jsonrpc":"2.0", "id":6, "method":"tools/call", "params":{"name":"data_read"}
            }),
        )
    };
    let large_reply = tokio::spawn({
        let http = http.clone();
        let request = request();
        async move { http.handle(request).await }
    });
    let event = get_call(&mut events).await;
    let value = json!({"content":"\n".repeat(96 * 1024)});
    bridge.finish(&event.id, Some(value.clone()), None);
    let reply = response_json(large_reply.await.unwrap()).await;
    assert_eq!(reply["result"]["structuredContent"], value);
    let text = reply["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.len() > 128 * 1024);
    assert_eq!(serde_json::from_str::<Value>(text).unwrap(), value);

    let oversized_reply = tokio::spawn({
        let http = http.clone();
        let request = request();
        async move { http.handle(request).await }
    });
    let event = get_call(&mut events).await;
    bridge.finish(
        &event.id,
        Some(json!({"content":"\n".repeat(MAX_RESULT_BYTES)})),
        None,
    );
    let error = response_json(oversized_reply.await.unwrap()).await;
    assert_eq!(error["result"]["isError"], true);

    let pending = tokio::spawn({
        let http = http.clone();
        let request = request();
        async move { http.handle(request).await }
    });
    let _ = get_call(&mut events).await;
    bridge.revoke(&client.client.id).unwrap();
    assert!(
        matches!(next_event(&mut events).await, BridgeEvent::ClientRevoked(id) if id == client.client.id)
    );
    assert_eq!(pending.await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        http.handle(request()).await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn limits_in_flight_tools_without_blocking_another_grant() {
    let (bridge, mut events) = bridge();
    let busy = grant(&bridge, "busy client", Scope::Data);
    let ready = grant(&bridge, "ready client", Scope::Data);
    let http = Arc::new(LocalHttp::new(AUTHORITY.into(), bridge.clone()));
    let request = |token, id| {
        post(
            Some(token),
            json!({
                "jsonrpc":"2.0", "id":id, "method":"tools/call", "params":{"name":"data_read"}
            }),
        )
    };
    let mut pending = Vec::new();
    for id in 0..4 {
        let http = http.clone();
        let request = request(&busy.token, id);
        pending.push(tokio::spawn(async move { http.handle(request).await }));
        assert_eq!(get_call(&mut events).await.client_id, busy.client.id);
    }

    let response = response_json(http.handle(request(&busy.token, 4)).await).await;
    assert_eq!(response["result"]["isError"], true);
    assert!(events.try_recv().is_err());

    let accepted = tokio::spawn({
        let http = http.clone();
        let request = request(&ready.token, 0);
        async move { http.handle(request).await }
    });
    let event = get_call(&mut events).await;
    assert_eq!(event.client_id, ready.client.id);
    bridge.finish(&event.id, Some(json!({"ok":true})), None);
    assert_eq!(
        response_json(accepted.await.unwrap()).await["result"]["structuredContent"]["ok"],
        true
    );

    bridge.stop();
    for call in pending {
        assert_eq!(call.await.unwrap().status(), StatusCode::UNAUTHORIZED);
    }
}

#[tokio::test]
async fn real_loopback_listener_can_stop_with_no_remaining_credentials() {
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let address = listener.local_addr().unwrap();
    let (bridge, mut events) = bridge();
    let client = grant(&bridge, "caller", Scope::Data);
    let task = tokio::spawn(serve(listener, address.to_string(), bridge.clone()));
    let mut stream = TcpStream::connect(address).await.unwrap();
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#;
    let request = format!(
        "POST /mcp HTTP/1.1\r\nHost: {address}\r\nAuthorization: Bearer {}\r\nAccept: application/json, text/event-stream\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
        client.token, body.len()
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut response = Vec::new();
    tokio::time::timeout(Duration::from_secs(3), stream.read_to_end(&mut response))
        .await
        .unwrap()
        .unwrap();
    let response = String::from_utf8(response).unwrap();
    assert!(response.starts_with("HTTP/1.1 200 OK"));
    assert!(response.contains("data_read"));
    assert!(!response.contains("workspace_status"));
    assert!(!response.contains(&client.token));

    bridge.stop();
    assert!(matches!(
        next_event(&mut events).await,
        BridgeEvent::Stopped
    ));
    task.await.unwrap();
    assert!(bridge.access_status().0.is_empty());
    assert!(bridge.authenticate(&client.token).is_none());
    assert!(TcpStream::connect(address).await.is_err());
}
