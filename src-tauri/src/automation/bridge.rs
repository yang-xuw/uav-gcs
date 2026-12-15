mod access;
mod guide;
mod permissions;

use access::{access_tools, AccessTool};
pub(super) use guide::server_instructions;
use guide::{guide_result, guide_tool, GUIDE_TOOL};
pub(super) use permissions::PermissionRequest;
use permissions::{
    permission_request_tool, validate_client_name, validate_scopes, PermissionChange,
    PERMISSION_TOOL,
};
use rmcp::model::{CallToolResult, ContentBlock, JsonObject, RequestId, Tool, ToolAnnotations};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use subtle::ConstantTimeEq;
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

pub(super) const MAX_RESULT_BYTES: usize = 256 * 1024;
// An object is sent as structured content and as JSON text, which escapes quotes and slashes.
pub(super) const MAX_RESPONSE_BYTES: usize = MAX_RESULT_BYTES * 3 + 16 * 1024;
const MAX_CLIENTS: usize = 32;
const MAX_GRANT_STORE_BYTES: usize = 16 * 1024 * 1024;
const MAX_CALLS: usize = 8;
const MAX_CLIENT_CALLS: usize = 4;
const CALL_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Scope {
    Workspace,
    Data,
    Connection,
    DeviceRead,
    DeviceMaintenance,
    LanTransfer,
    Access,
}

pub(super) const SCOPES: [Scope; 7] = [
    Scope::Workspace,
    Scope::Data,
    Scope::Connection,
    Scope::DeviceRead,
    Scope::DeviceMaintenance,
    Scope::LanTransfer,
    Scope::Access,
];

/// Grants saved before LAN Transfer and access management existed hold only these scopes.
const LEGACY_SCOPES: [Scope; 5] = [
    Scope::Workspace,
    Scope::Data,
    Scope::Connection,
    Scope::DeviceRead,
    Scope::DeviceMaintenance,
];
const SCOPE_REVISION: u8 = 1;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ToolDefinition {
    name: String,
    description: String,
    scope: Option<Scope>,
    #[serde(default)]
    annotations: Option<ToolAnnotations>,
    input_schema: JsonObject,
}

#[derive(PartialEq)]
pub(super) struct ScopedTool {
    tool: Tool,
    scope: Option<Scope>,
}

pub(super) fn register_catalog(
    definitions: Vec<ToolDefinition>,
) -> Result<Arc<[ScopedTool]>, String> {
    if definitions.is_empty() {
        return Err("The MCP tool catalog is empty.".into());
    }
    let mut names = HashSet::new();
    let mut catalog = Vec::new();
    let native = [guide_tool(), permission_request_tool()]
        .into_iter()
        .chain(access_tools());
    for definition in definitions.into_iter().chain(native) {
        let ToolDefinition {
            name,
            description,
            scope,
            annotations,
            input_schema,
        } = definition;
        if name.is_empty()
            || name.len() > 96
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_-.".contains(&byte))
            || !names.insert(name.clone())
        {
            return Err(format!(
                "The MCP tool name {name:?} is invalid or duplicated."
            ));
        }
        if scope.is_none()
            && !matches!(
                name.as_str(),
                "task_status" | "task_cancel" | PERMISSION_TOOL | GUIDE_TOOL
            )
        {
            return Err(format!(
                "The MCP tool {name} is missing its required scope."
            ));
        }
        if description.trim().is_empty()
            || input_schema.get("type").and_then(Value::as_str) != Some("object")
        {
            return Err(format!(
                "The MCP tool {name} has an invalid description or input schema."
            ));
        }
        let mut tool = Tool::new(name, description, input_schema);
        if let Some(annotations) = annotations {
            tool = tool.with_annotations(annotations);
        }
        catalog.push(ScopedTool { tool, scope });
    }
    Ok(catalog.into())
}

#[derive(Clone, Deserialize, PartialEq, Eq, Serialize)]
pub(crate) struct Client {
    pub(super) id: String,
    name: String,
    scopes: Vec<Scope>,
    #[serde(default)]
    revision: u64,
}

#[derive(Serialize)]
pub(crate) struct GrantedClient {
    pub(super) client: Client,
    pub(super) token: String,
}

#[derive(Clone)]
pub(super) struct Caller {
    pub(super) id: String,
    pub(super) revoked: CancellationToken,
}

#[derive(Deserialize, Serialize)]
struct ClientGrant {
    client: Client,
    key_hash: [u8; 32],
    #[serde(default)]
    scope_revision: u8,
    #[serde(skip)]
    revoked: CancellationToken,
}

impl ClientGrant {
    /// Grants that held every scope before a new one was added receive it once.
    fn upgrade_scopes(&mut self) -> bool {
        if self.scope_revision >= SCOPE_REVISION {
            return false;
        }
        self.scope_revision = SCOPE_REVISION;
        let scopes = &mut self.client.scopes;
        if LEGACY_SCOPES.iter().all(|scope| scopes.contains(scope)) {
            scopes.extend(SCOPES.iter().filter(|scope| !LEGACY_SCOPES.contains(scope)));
        }
        true
    }
}

fn load_grants(path: &Path) -> Result<Vec<ClientGrant>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Could not open MCP client grants: {error}")),
    };
    let mut content = Vec::new();
    file.take((MAX_GRANT_STORE_BYTES + 1) as u64)
        .read_to_end(&mut content)
        .map_err(|error| format!("Could not read MCP client grants: {error}"))?;
    if content.len() > MAX_GRANT_STORE_BYTES {
        return Err("The MCP client grant file exceeds the size limit.".into());
    }
    let grants: Vec<ClientGrant> = serde_json::from_slice(&content)
        .map_err(|error| format!("Could not decode MCP client grants: {error}"))?;
    let mut ids = HashSet::new();
    if grants.len() > MAX_CLIENTS || grants.iter().any(|grant| !ids.insert(&grant.client.id)) {
        return Err("The MCP client grant file contains invalid client records.".into());
    }
    Ok(grants)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ToolCall {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) arguments: JsonObject,
    pub(super) client_id: String,
    pub(super) client_name: String,
}

pub(super) enum BridgeEvent {
    ToolCall(ToolCall),
    CallCancelled(String),
    ClientRevoked(String),
    ClientAccessReduced(String),
    PermissionRequested(String),
    AccessChanged,
    Stopped,
}

struct PendingCall {
    client_id: String,
    request_id: RequestId,
    responder: oneshot::Sender<CallToolResult>,
}

struct ClientState {
    clients: Vec<ClientGrant>,
    pending: HashMap<String, PendingCall>,
    permission_changes: HashMap<String, PermissionChange>,
}

pub(super) struct Bridge {
    pub(super) stopped: CancellationToken,
    catalog: Arc<[ScopedTool]>,
    state: Mutex<ClientState>,
    grants_file: Option<PathBuf>,
    emit: Box<dyn Fn(BridgeEvent) -> Result<(), String> + Send + Sync>,
}

impl Bridge {
    pub(super) fn new(
        catalog: Arc<[ScopedTool]>,
        grants_file: Option<PathBuf>,
        emit: impl Fn(BridgeEvent) -> Result<(), String> + Send + Sync + 'static,
    ) -> Result<Self, String> {
        let stopped = CancellationToken::new();
        let mut clients = grants_file
            .as_deref()
            .map(load_grants)
            .transpose()?
            .unwrap_or_default();
        let mut upgraded = false;
        for grant in &mut clients {
            grant.revoked = stopped.child_token();
            upgraded |= grant.upgrade_scopes();
        }
        let bridge = Self {
            stopped,
            catalog,
            state: Mutex::new(ClientState {
                clients,
                pending: HashMap::new(),
                permission_changes: HashMap::new(),
            }),
            grants_file,
            emit: Box::new(emit),
        };
        if upgraded {
            bridge.persist_grants(bridge.state().clients.iter())?;
        }
        Ok(bridge)
    }

    fn persist_grants<'a>(
        &self,
        grants: impl Iterator<Item = &'a ClientGrant>,
    ) -> Result<(), String> {
        if let Some(path) = &self.grants_file {
            let grants: Vec<_> = grants.collect();
            let content = serde_json::to_string(&grants)
                .map_err(|error| format!("Could not encode MCP client grants: {error}"))?;
            if content.len() > MAX_GRANT_STORE_BYTES {
                return Err("The MCP client grants exceed the storage limit.".into());
            }
            let directory = path
                .parent()
                .ok_or("The MCP client grant path has no directory.")?;
            fs::create_dir_all(directory).map_err(|error| {
                format!("Could not create the MCP client grant directory: {error}")
            })?;
            crate::archive::write_text_document(path, &content)
                .map_err(|error| format!("Could not save MCP client grants: {error}"))?;
        }
        Ok(())
    }

    fn state(&self) -> MutexGuard<'_, ClientState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(super) fn grant(&self, name: String, scopes: Vec<Scope>) -> Result<GrantedClient, String> {
        let name = validate_client_name(&name)?;
        validate_scopes(&scopes)?;
        if scopes.is_empty() {
            return Err("Select one or more MCP scopes.".into());
        }
        let client = Client {
            id: super::random_hex::<16>()?,
            name: name.into(),
            scopes,
            revision: 0,
        };
        let token = super::random_hex::<32>()?;
        let key_hash = Sha256::digest(token.as_bytes()).into();
        let mut state = self.state();
        if self.stopped.is_cancelled() {
            return Err("The MCP server stopped before granting client access.".into());
        }
        if state.clients.len() >= MAX_CLIENTS {
            return Err("The MCP client limit has been reached.".into());
        }
        let grant = ClientGrant {
            client: client.clone(),
            key_hash,
            scope_revision: SCOPE_REVISION,
            revoked: self.stopped.child_token(),
        };
        self.persist_grants(state.clients.iter().chain(std::iter::once(&grant)))?;
        state.clients.push(grant);
        Ok(GrantedClient { client, token })
    }

    pub(super) fn authenticate(&self, token: &str) -> Option<Caller> {
        if token.len() != 64 || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        let digest: [u8; 32] = Sha256::digest(token.as_bytes()).into();
        let state = self.state();
        // Scan the whole bounded list so token lookup does not depend on a prefix or grant index.
        let mut caller = None;
        for grant in &state.clients {
            if bool::from(grant.key_hash.ct_eq(&digest)) {
                caller = Some(Caller {
                    id: grant.client.id.clone(),
                    revoked: grant.revoked.clone(),
                });
            }
        }
        caller
    }

    pub(super) fn list_tools(&self, id: &str) -> Result<Vec<Tool>, String> {
        let state = self.state();
        let client = active_client(&state, id)?;
        Ok(self
            .catalog
            .iter()
            .filter(|entry| allowed(client, entry))
            .map(|entry| entry.tool.clone())
            .collect())
    }

    pub(super) async fn dispatch(
        &self,
        client_id: &str,
        request_id: RequestId,
        name: String,
        arguments: JsonObject,
    ) -> Result<CallToolResult, String> {
        {
            let state = self.state();
            let client = active_client(&state, client_id)?;
            if !self
                .catalog
                .iter()
                .any(|entry| entry.tool.name == name && allowed(client, entry))
            {
                return Err("This MCP tool is unavailable to the client.".into());
            }
        }
        if name == GUIDE_TOOL {
            return Ok(guide_result());
        }
        if name == PERMISSION_TOOL {
            return self.handle_permission_request(client_id, arguments);
        }
        if let Some(tool) = AccessTool::named(&name) {
            return self.handle_access_tool(tool, client_id, arguments);
        }
        let (sender, receiver) = oneshot::channel();
        let id = super::random_hex::<16>()?;
        {
            let mut state = self.state();
            let client = active_client(&state, client_id)?;
            let mut client_calls = state
                .pending
                .values()
                .filter(|call| call.client_id == client_id);
            if state.pending.len() >= MAX_CALLS || client_calls.clone().count() >= MAX_CLIENT_CALLS
            {
                return Ok(tool_error(
                    "The MCP server is busy. Try again after a call completes.",
                ));
            }
            if client_calls.any(|call| call.request_id == request_id) {
                return Err("This MCP request ID is already in use by the client.".into());
            }
            let event = BridgeEvent::ToolCall(ToolCall {
                id: id.clone(),
                client_id: client_id.into(),
                client_name: client.client.name.clone(),
                name,
                arguments,
            });
            state.pending.insert(
                id.clone(),
                PendingCall {
                    client_id: client_id.into(),
                    request_id,
                    responder: sender,
                },
            );
            // Keep publication and revocation ordered across the HTTP and WebView threads.
            if (self.emit)(event).is_err() {
                state.pending.remove(&id);
                return Ok(tool_error(
                    "The main application window cannot receive MCP tool calls.",
                ));
            }
        }

        let _pending = PendingGuard { bridge: self, id };
        let result = match tokio::time::timeout(CALL_TIMEOUT, receiver).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => tool_error("The MCP client's access ended."),
            Err(_) => tool_error("The MCP tool call timed out."),
        };
        Ok(result)
    }

    pub(super) fn finish(&self, id: &str, result: Option<Value>, error: Option<String>) {
        let Some(call) = self.state().pending.remove(id) else {
            return;
        };
        let response = match error {
            Some(error) if !error.is_empty() && error.len() <= 4096 => tool_error(error),
            Some(_) => tool_error("The application reported an invalid MCP error."),
            None => tool_result(result.unwrap_or(Value::Null)),
        };
        let _ = call.responder.send(response);
    }

    pub(super) fn cancel(&self, client_id: &str, request_id: &RequestId) {
        let mut state = self.state();
        let id = state.pending.iter().find_map(|(id, call)| {
            (call.client_id == client_id && &call.request_id == request_id).then(|| id.clone())
        });
        if let Some(id) = id {
            if let Some(call) = state.pending.remove(&id) {
                let _ = (self.emit)(BridgeEvent::CallCancelled(id));
                let _ = call
                    .responder
                    .send(tool_error("The MCP client cancelled this request."));
            }
        }
    }

    pub(super) fn revoke(&self, id: &str) -> Result<(), String> {
        let mut state = self.state();
        if self.stopped.is_cancelled() {
            return Err("The MCP server stopped before revoking client access.".into());
        }
        if let Some(index) = state.clients.iter().position(|grant| grant.client.id == id) {
            self.persist_grants(state.clients.iter().filter(|grant| grant.client.id != id))?;
            let grant = state.clients.remove(index);
            grant.revoked.cancel();
            state.pending.retain(|_, call| call.client_id != id);
            state.permission_changes.remove(id);
            let _ = (self.emit)(BridgeEvent::ClientRevoked(id.into()));
        }
        Ok(())
    }

    pub(super) fn stop(&self) {
        let mut state = self.state();
        self.stopped.cancel();
        state.clients.clear();
        state.pending.clear();
        state.permission_changes.clear();
        let _ = (self.emit)(BridgeEvent::Stopped);
    }
}

fn active_client<'a>(state: &'a ClientState, id: &str) -> Result<&'a ClientGrant, String> {
    state
        .clients
        .iter()
        .find(|grant| grant.client.id == id)
        .ok_or_else(|| "The MCP client's access ended.".into())
}

fn allowed(client: &ClientGrant, entry: &ScopedTool) -> bool {
    entry
        .scope
        .is_none_or(|scope| client.client.scopes.contains(&scope))
}

struct PendingGuard<'a> {
    bridge: &'a Bridge,
    id: String,
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        let mut state = self.bridge.state();
        if state.pending.remove(&self.id).is_some() {
            let _ = (self.bridge.emit)(BridgeEvent::CallCancelled(self.id.clone()));
        }
    }
}

fn tool_error(message: impl Into<String>) -> CallToolResult {
    CallToolResult::error(vec![ContentBlock::text(message.into())])
}

fn tool_result(value: Value) -> CallToolResult {
    if encoded_size(&value, MAX_RESULT_BYTES).is_none() {
        return tool_error(
            "The MCP result exceeds the response size limit. Request a smaller result.",
        );
    }
    if value.is_object() {
        CallToolResult::structured(value)
    } else {
        CallToolResult::success(vec![ContentBlock::text(value.to_string())])
    }
}

fn encoded_size(value: &impl Serialize, limit: usize) -> Option<usize> {
    struct Counter {
        count: usize,
        limit: usize,
    }
    impl Write for Counter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.count += bytes.len();
            if self.count > self.limit {
                return Err(io::Error::other("MCP JSON size limit exceeded"));
            }
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut counter = Counter { count: 0, limit };
    serde_json::to_writer(&mut counter, value).ok()?;
    Some(counter.count)
}
