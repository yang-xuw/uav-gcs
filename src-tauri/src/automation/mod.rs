mod bridge;
mod http;
mod paths;

use bridge::{
    register_catalog, Bridge, BridgeEvent, Client, GrantedClient, PermissionRequest,
    PermissionReview, Scope, ScopedTool, ToolDefinition,
};
use paths::Access;
use serde::Serialize;
use serde_json::Value;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{Emitter, EventTarget, Manager, State, WebviewWindow};

pub(crate) const MAIN_WINDOW: &str = "main";
const MCP_PORT: u16 = 32123;

#[derive(Default)]
pub(crate) struct Automation(Mutex<Lifecycle>);

#[derive(Default)]
struct Lifecycle {
    catalog: Option<Arc<[ScopedTool]>>,
    running: Option<Running>,
}

struct Running {
    endpoint: String,
    default_directory: Option<String>,
    bridge: Arc<Bridge>,
    listener: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    endpoint: Option<String>,
    clients: Vec<Client>,
    default_directory: Option<String>,
    permission_requests: Vec<PermissionRequest>,
}

impl Lifecycle {
    fn status(&self) -> Status {
        match &self.running {
            Some(running) => {
                let (clients, permission_requests) = running.bridge.access_status();
                Status {
                    endpoint: Some(running.endpoint.clone()),
                    default_directory: running.default_directory.clone(),
                    clients,
                    permission_requests,
                }
            }
            None => Status {
                endpoint: None,
                clients: Vec::new(),
                default_directory: None,
                permission_requests: Vec::new(),
            },
        }
    }
}

impl Automation {
    fn lifecycle(&self) -> MutexGuard<'_, Lifecycle> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn active(&self) -> Result<Arc<Bridge>, String> {
        self.lifecycle()
            .running
            .as_ref()
            .map(|running| running.bridge.clone())
            .ok_or_else(|| "The local MCP server is off.".into())
    }

    fn request_stop(&self) -> Option<Running> {
        let mut lifecycle = self.lifecycle();
        let running = lifecycle.running.take()?;
        running.bridge.stop();
        Some(running)
    }

    pub(crate) fn stop(&self) {
        let _ = self.request_stop();
    }
}

#[tauri::command]
pub(crate) fn mcp_register_tools(
    window: WebviewWindow,
    state: State<'_, Automation>,
    tools: Vec<ToolDefinition>,
) -> Result<(), String> {
    main_window(&window)?;
    let catalog = register_catalog(tools)?;
    let mut lifecycle = state.lifecycle();
    if lifecycle.running.is_some() && lifecycle.catalog.as_ref() != Some(&catalog) {
        return Err("Stop the local MCP server before changing its tool catalog.".into());
    }
    lifecycle.catalog = Some(catalog);
    Ok(())
}

#[tauri::command]
pub(crate) async fn mcp_start(
    window: WebviewWindow,
    state: State<'_, Automation>,
) -> Result<Status, String> {
    main_window(&window)?;
    let mut lifecycle = state.lifecycle();
    if lifecycle.running.is_some() {
        return Ok(lifecycle.status());
    }
    let catalog = lifecycle
        .catalog
        .clone()
        .ok_or("The MCP tool catalog is unavailable.")?;
    let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, MCP_PORT);
    let listener = std::net::TcpListener::bind(address)
        .map_err(|error| format!("Could not start the local MCP listener at {address}: {error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("Could not configure the local MCP listener: {error}"))?;
    let authority = listener
        .local_addr()
        .map_err(|error| format!("Could not read the local MCP listener address: {error}"))?
        .to_string();
    let listener = tokio::net::TcpListener::from_std(listener)
        .map_err(|error| format!("Could not register the local MCP listener: {error}"))?;
    let grants_file = window
        .path()
        .app_data_dir()
        .map_err(|error| format!("Could not resolve the MCP client grant directory: {error}"))?
        .join("mcp-client-grants");
    let default_directory = crate::documents::ensure_app_document_directories(window.app_handle())
        .ok()
        .and_then(|path| path.into_os_string().into_string().ok());
    let bridge = Arc::new(Bridge::new(catalog, Some(grants_file), move |event| {
        emit(&window, event)
    })?);
    let endpoint = format!("http://{authority}{}", http::ENDPOINT_PATH);
    let listener = tauri::async_runtime::spawn(http::serve(listener, authority, bridge.clone()));
    lifecycle.running = Some(Running {
        endpoint,
        default_directory,
        bridge,
        listener,
    });
    Ok(lifecycle.status())
}

#[tauri::command]
pub(crate) fn mcp_status(
    window: WebviewWindow,
    state: State<'_, Automation>,
) -> Result<Status, String> {
    main_window(&window)?;
    Ok(state.lifecycle().status())
}

#[tauri::command]
pub(crate) async fn mcp_stop(
    window: WebviewWindow,
    state: State<'_, Automation>,
) -> Result<Status, String> {
    main_window(&window)?;
    if let Some(running) = state.request_stop() {
        let _ = running.listener.await;
    }
    Ok(state.lifecycle().status())
}

#[tauri::command]
pub(crate) async fn mcp_grant_client(
    window: WebviewWindow,
    state: State<'_, Automation>,
    name: String,
    scopes: Vec<Scope>,
    directories: Vec<String>,
) -> Result<GrantedClient, String> {
    main_window(&window)?;
    let bridge = state.active()?;
    tauri::async_runtime::spawn_blocking(move || bridge.grant(name, scopes, directories))
        .await
        .map_err(|_| "Could not grant MCP client access.")?
}

#[tauri::command]
pub(crate) async fn mcp_revoke_client(
    window: WebviewWindow,
    state: State<'_, Automation>,
    id: String,
) -> Result<Status, String> {
    main_window(&window)?;
    let bridge = state.active()?;
    tauri::async_runtime::spawn_blocking(move || bridge.revoke(&id))
        .await
        .map_err(|_| "Could not revoke MCP client access.")??;
    Ok(state.lifecycle().status())
}

#[tauri::command]
pub(crate) async fn mcp_update_client(
    window: WebviewWindow,
    state: State<'_, Automation>,
    id: String,
    revision: u64,
    name: String,
    scopes: Vec<Scope>,
    directories: Vec<String>,
) -> Result<Status, String> {
    main_window(&window)?;
    let bridge = state.active()?;
    tauri::async_runtime::spawn_blocking(move || {
        bridge.update_client(&id, revision, name, scopes, directories)
    })
    .await
    .map_err(|_| "Could not update the MCP credential.")??;
    Ok(state.lifecycle().status())
}

#[tauri::command]
pub(crate) async fn mcp_review_permission_request(
    window: WebviewWindow,
    state: State<'_, Automation>,
    id: String,
) -> Result<PermissionReview, String> {
    main_window(&window)?;
    let bridge = state.active()?;
    tauri::async_runtime::spawn_blocking(move || bridge.review_permission_request(&id))
        .await
        .map_err(|_| "Could not review the MCP permission request.")?
}

#[tauri::command]
pub(crate) async fn mcp_decide_permission_request(
    window: WebviewWindow,
    state: State<'_, Automation>,
    id: String,
    approved: bool,
) -> Result<Status, String> {
    main_window(&window)?;
    let bridge = state.active()?;
    tauri::async_runtime::spawn_blocking(move || bridge.decide_permission_request(&id, approved))
        .await
        .map_err(|_| "Could not decide the MCP permission request.")??;
    Ok(state.lifecycle().status())
}

#[tauri::command]
pub(crate) async fn mcp_validate_path(
    window: WebviewWindow,
    state: State<'_, Automation>,
    client_id: String,
    path: String,
    access: Access,
) -> Result<String, String> {
    main_window(&window)?;
    let bridge = state.active()?;
    tauri::async_runtime::spawn_blocking(move || {
        bridge.validate_path(&client_id, Path::new(&path), access)
    })
    .await
    .map_err(|_| "Could not validate the MCP file path.")?
}

#[tauri::command]
pub(crate) fn mcp_finish_call(
    window: WebviewWindow,
    state: State<'_, Automation>,
    id: String,
    result: Option<Value>,
    error: Option<String>,
) -> Result<(), String> {
    main_window(&window)?;
    if let Ok(bridge) = state.active() {
        bridge.finish(&id, result, error);
    }
    Ok(())
}

fn main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != MAIN_WINDOW {
        return Err("MCP administration is available in the main application window.".into());
    }
    Ok(())
}

fn emit(window: &WebviewWindow, event: BridgeEvent) -> Result<(), String> {
    #[derive(Clone, Serialize)]
    struct EventId {
        id: String,
    }

    #[derive(Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PermissionRequested {
        client_name: String,
    }

    let target = EventTarget::webview_window(MAIN_WINDOW);
    match event {
        BridgeEvent::ToolCall(call) => window.emit_to(target, "mcp-tool-call", call),
        BridgeEvent::CallCancelled(id) => {
            window.emit_to(target, "mcp-call-cancelled", EventId { id })
        }
        BridgeEvent::ClientRevoked(id) => {
            window.emit_to(target, "mcp-client-revoked", EventId { id })
        }
        BridgeEvent::ClientAccessReduced(id) => {
            window.emit_to(target, "mcp-client-access-reduced", EventId { id })
        }
        BridgeEvent::PermissionRequested(client_name) => window.emit_to(
            target,
            "mcp-permission-requested",
            PermissionRequested { client_name },
        ),
        BridgeEvent::Stopped => window.emit_to(target, "mcp-stopped", ()),
    }
    .map_err(|_| "Could not reach the MCP window.".into())
}

fn random_hex<const N: usize>() -> Result<String, String> {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| "Could not obtain randomness for MCP credentials.")?;
    let mut value = String::with_capacity(N * 2);
    for byte in bytes {
        value.push(char::from(DIGITS[usize::from(byte >> 4)]));
        value.push(char::from(DIGITS[usize::from(byte & 15)]));
    }
    Ok(value)
}
