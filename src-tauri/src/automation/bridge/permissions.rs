use super::*;
use serde_json::json;

pub(super) const PERMISSION_TOOL: &str = "client_request_permissions";
const MAX_REASON_CHARACTERS: usize = 512;

pub(super) fn permission_request_tool() -> ToolDefinition {
    ToolDefinition {
        name: PERMISSION_TOOL.into(),
        description: "Request a scope change for the calling credential. Settings → AI access, or a client with the access scope, must approve it. Provide scopes as the complete replacement list. With no scopes, read current permissions and the latest request. Pass requestId to check that request. Refresh tools/list after approval.".into(),
        scope: None,
        annotations: Some(
            ToolAnnotations::new()
                .read_only(false)
                .destructive(false)
                .idempotent(true)
                .open_world(false),
        ),
        input_schema: json!({
            "type": "object",
            "additionalProperties": false,
            "properties": {
                "scopes": {
                    "type": "array", "maxItems": SCOPES.len(), "uniqueItems": true,
                    "items": {"enum": SCOPES}
                },
                "reason": {"type": "string", "maxLength": MAX_REASON_CHARACTERS},
                "requestId": {"type": "string", "minLength": 1, "maxLength": 32}
            }
        }).as_object().expect("permission tool object schema").clone(),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PermissionArguments {
    scopes: Option<Vec<Scope>>,
    reason: Option<String>,
    request_id: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum RequestState {
    Pending,
    Approved,
    Denied,
    Superseded,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PermissionRequest {
    id: String,
    client_id: String,
    scopes: Vec<Scope>,
    reason: Option<String>,
    state: RequestState,
}

pub(super) struct PermissionChange {
    request: PermissionRequest,
}

pub(super) fn validate_client_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name.len() > 120 || name.chars().any(char::is_control) {
        return Err(
            "Enter an MCP client name of up to 120 bytes without control characters.".into(),
        );
    }
    Ok(name)
}

pub(super) fn validate_scopes(scopes: &[Scope]) -> Result<(), String> {
    if scopes.len() > SCOPES.len()
        || scopes
            .iter()
            .enumerate()
            .any(|(index, scope)| scopes[..index].contains(scope))
    {
        return Err("Select distinct MCP scopes.".into());
    }
    Ok(())
}

impl Bridge {
    pub(in crate::automation) fn access_status(&self) -> (Vec<Client>, Vec<PermissionRequest>) {
        let state = self.state();
        let clients: Vec<_> = state
            .clients
            .iter()
            .map(|grant| grant.client.clone())
            .collect();
        let requests = clients
            .iter()
            .filter_map(|client| state.permission_changes.get(&client.id))
            .filter(|change| change.request.state == RequestState::Pending)
            .map(|change| change.request.clone())
            .collect();
        (clients, requests)
    }

    pub(super) fn handle_permission_request(
        &self,
        client_id: &str,
        arguments: JsonObject,
    ) -> Result<CallToolResult, String> {
        let args: PermissionArguments = serde_json::from_value(Value::Object(arguments))
            .map_err(|error| format!("Invalid MCP permission request: {error}"))?;
        let mut state = self.state();
        let client = active_client(&state, client_id)?.client.clone();
        let previous = state
            .permission_changes
            .get(client_id)
            .map(|change| &change.request);
        let Some(scopes) = args.scopes else {
            if args.reason.is_some() {
                return Err("Supply permission changes when including a reason.".into());
            }
            if args
                .request_id
                .is_some_and(|id| previous.is_none_or(|request| request.id != id))
            {
                return Err("This MCP permission request is unavailable to the client.".into());
            }
            return Ok(tool_result(
                json!({ "client": client, "request": previous }),
            ));
        };
        if args.request_id.is_some() {
            return Err("Pass requestId only when checking an existing permission request.".into());
        }
        validate_scopes(&scopes)?;
        if args
            .reason
            .as_ref()
            .is_some_and(|reason| reason.chars().count() > MAX_REASON_CHARACTERS)
        {
            return Err(format!("The permission request reason can contain up to {MAX_REASON_CHARACTERS} characters."));
        }
        let reason = args
            .reason
            .map(|reason| reason.trim().to_owned())
            .filter(|reason| !reason.is_empty());
        if let Some(previous) = previous.filter(|request| request.state == RequestState::Pending) {
            if same_items(&scopes, &previous.scopes) {
                return Ok(tool_result(
                    json!({ "client": client, "request": previous }),
                ));
            }
            return Err("This credential already has a pending permission request.".into());
        }
        if same_items(&scopes, &client.scopes) {
            return Err("The requested permissions are already active.".into());
        }

        let request = PermissionRequest {
            id: super::super::random_hex::<16>()?,
            client_id: client_id.into(),
            scopes,
            reason,
            state: RequestState::Pending,
        };
        state.permission_changes.insert(
            client_id.into(),
            PermissionChange {
                request: request.clone(),
            },
        );
        let _ = (self.emit)(BridgeEvent::PermissionRequested(client.name.clone()));
        Ok(tool_result(json!({ "client": client, "request": request })))
    }

    pub(in crate::automation) fn update_client(
        &self,
        id: &str,
        revision: u64,
        name: String,
        scopes: Vec<Scope>,
    ) -> Result<(), String> {
        let name = validate_client_name(&name)?.to_owned();
        validate_scopes(&scopes)?;
        let mut state = self.state();
        let index = client_index(&state, id)?;
        require_revision(&state.clients[index], revision)?;
        self.replace_client(&mut state, index, name, scopes)?;
        if state.clients[index].client.revision != revision {
            if let Some(change) = state
                .permission_changes
                .get_mut(id)
                .filter(|change| change.request.state == RequestState::Pending)
            {
                change.request.state = RequestState::Superseded;
            }
        }
        Ok(())
    }

    pub(in crate::automation) fn decide_permission_request(
        &self,
        id: &str,
        approved: bool,
    ) -> Result<(), String> {
        let mut state = self.state();
        let request = pending_request(&state, id)?.clone();
        if approved {
            let index = client_index(&state, &request.client_id)?;
            let name = state.clients[index].client.name.clone();
            self.replace_client(&mut state, index, name, request.scopes)?;
        }
        let change = state
            .permission_changes
            .get_mut(&request.client_id)
            .expect("pending request");
        change.request.state = if approved {
            RequestState::Approved
        } else {
            RequestState::Denied
        };
        Ok(())
    }

    fn replace_client(
        &self,
        state: &mut ClientState,
        index: usize,
        name: String,
        scopes: Vec<Scope>,
    ) -> Result<(), String> {
        let previous = &state.clients[index];
        if name == previous.client.name && same_items(&scopes, &previous.client.scopes) {
            return Ok(());
        }
        let restricted = previous
            .client
            .scopes
            .iter()
            .any(|scope| !scopes.contains(scope));
        let next = ClientGrant {
            client: Client {
                name,
                scopes,
                revision: previous
                    .client
                    .revision
                    .checked_add(1)
                    .ok_or("Invalid MCP client revision.")?,
                id: previous.client.id.clone(),
            },
            key_hash: previous.key_hash,
            scope_revision: previous.scope_revision,
            revoked: if restricted {
                self.stopped.child_token()
            } else {
                previous.revoked.clone()
            },
        };
        self.persist_grants(state.clients.iter().enumerate().map(|(i, grant)| {
            if i == index {
                &next
            } else {
                grant
            }
        }))?;
        let previous = std::mem::replace(&mut state.clients[index], next);
        if restricted {
            let id = previous.client.id;
            previous.revoked.cancel();
            state.pending.retain(|_, call| call.client_id != id);
            let _ = (self.emit)(BridgeEvent::ClientAccessReduced(id));
        }
        Ok(())
    }
}

fn same_items<T: PartialEq>(left: &[T], right: &[T]) -> bool {
    left.len() == right.len()
        && left.iter().all(|value| right.contains(value))
        && right.iter().all(|value| left.contains(value))
}

fn client_index(state: &ClientState, id: &str) -> Result<usize, String> {
    state
        .clients
        .iter()
        .position(|grant| grant.client.id == id)
        .ok_or_else(|| "The MCP client's access ended.".into())
}

fn require_revision(grant: &ClientGrant, revision: u64) -> Result<(), String> {
    if grant.client.revision != revision {
        return Err("This MCP credential changed. Open its current settings before saving.".into());
    }
    Ok(())
}

fn pending_request<'a>(state: &'a ClientState, id: &str) -> Result<&'a PermissionRequest, String> {
    state
        .permission_changes
        .values()
        .map(|change| &change.request)
        .find(|request| request.id == id && request.state == RequestState::Pending)
        .ok_or_else(|| "This MCP permission request is no longer pending.".into())
}
