use super::*;
use crate::automation::paths::{validate_directory_paths, MAX_DIRECTORIES, MAX_PATH_BYTES};
use serde_json::json;

pub(super) const PERMISSION_TOOL: &str = "client_request_permissions";
const SCOPES: [Scope; 5] = [
    Scope::Workspace,
    Scope::Data,
    Scope::Connection,
    Scope::DeviceRead,
    Scope::DeviceMaintenance,
];
const MAX_REASON_CHARACTERS: usize = 512;

pub(super) fn permission_request_tool() -> ToolDefinition {
    ToolDefinition {
        name: PERMISSION_TOOL.into(),
        description: "Request a permission change for the calling credential. Settings → AI access must approve it. Provide scopes or directories as complete replacement lists for those fields. Omitted fields keep their current values. With no changes, read current permissions and the latest request. Pass requestId to check that request. Refresh tools/list after approval.".into(),
        scope: None,
        input_schema: json!({
            "type": "object",
            "additionalProperties": false,
            "properties": {
                "scopes": {
                    "type": "array", "maxItems": SCOPES.len(), "uniqueItems": true,
                    "items": {"enum": SCOPES}
                },
                "directories": {
                    "type": "array", "maxItems": MAX_DIRECTORIES,
                    "items": {"type": "string", "minLength": 1, "maxLength": MAX_PATH_BYTES}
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
    directories: Option<Vec<String>>,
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
    directories: Vec<String>,
    reason: Option<String>,
    state: RequestState,
}

#[derive(Serialize)]
pub(crate) struct PermissionReview {
    id: String,
    scopes: Vec<Scope>,
    directories: Vec<String>,
}

#[derive(Clone)]
struct ReviewedPermissions {
    scopes: Vec<Scope>,
    directories: Vec<AuthorizedDirectory>,
}

pub(super) struct PermissionChange {
    request: PermissionRequest,
    reviewed: Option<ReviewedPermissions>,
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
        if args.scopes.is_none() && args.directories.is_none() {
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
        }
        if args.request_id.is_some() {
            return Err("Pass requestId only when checking an existing permission request.".into());
        }

        let scopes = args.scopes.unwrap_or_else(|| client.scopes.clone());
        let directories = args
            .directories
            .unwrap_or_else(|| client.directories.clone());
        validate_scopes(&scopes)?;
        validate_directory_paths(&directories)?;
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
            if same_items(&scopes, &previous.scopes)
                && same_items(&directories, &previous.directories)
            {
                return Ok(tool_result(
                    json!({ "client": client, "request": previous }),
                ));
            }
            return Err("This credential already has a pending permission request.".into());
        }
        if same_items(&scopes, &client.scopes) && same_items(&directories, &client.directories) {
            return Err("The requested permissions are already active.".into());
        }

        let request = PermissionRequest {
            id: super::super::random_hex::<16>()?,
            client_id: client_id.into(),
            scopes,
            directories,
            reason,
            state: RequestState::Pending,
        };
        state.permission_changes.insert(
            client_id.into(),
            PermissionChange {
                request: request.clone(),
                reviewed: None,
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
        directories: Vec<String>,
    ) -> Result<(), String> {
        let name = validate_client_name(&name)?.to_owned();
        validate_scopes(&scopes)?;
        let existing = {
            let state = self.state();
            let grant = active_client(&state, id)?;
            require_revision(grant, revision)?;
            grant.directories.clone()
        };
        let directories = authorize_directories(directories, &existing)?;
        let mut state = self.state();
        let index = client_index(&state, id)?;
        require_revision(&state.clients[index], revision)?;
        self.replace_client(
            &mut state,
            index,
            name,
            ReviewedPermissions {
                scopes,
                directories,
            },
        )?;
        if state.clients[index].client.revision != revision {
            if let Some(change) = state
                .permission_changes
                .get_mut(id)
                .filter(|change| change.request.state == RequestState::Pending)
            {
                change.request.state = RequestState::Superseded;
                change.reviewed = None;
            }
        }
        Ok(())
    }

    pub(in crate::automation) fn review_permission_request(
        &self,
        id: &str,
    ) -> Result<PermissionReview, String> {
        let (request, existing) = {
            let state = self.state();
            let request = pending_request(&state, id)?;
            let change = &state.permission_changes[&request.client_id];
            if let Some(reviewed) = &change.reviewed {
                return Ok(review(id, reviewed));
            }
            let grant = active_client(&state, &request.client_id)?;
            (request.clone(), grant.directories.clone())
        };
        // Resolve paths only for the desktop review and retain the roots it displays.
        let directories = authorize_directories(request.directories, &existing)?;
        let mut state = self.state();
        pending_request(&state, id)?;
        let change = state
            .permission_changes
            .get_mut(&request.client_id)
            .expect("pending request");
        let reviewed = change.reviewed.get_or_insert(ReviewedPermissions {
            scopes: request.scopes,
            directories,
        });
        Ok(review(id, reviewed))
    }

    pub(in crate::automation) fn decide_permission_request(
        &self,
        id: &str,
        approved: bool,
    ) -> Result<(), String> {
        let mut state = self.state();
        let client_id = pending_request(&state, id)?.client_id.clone();
        if approved {
            let index = client_index(&state, &client_id)?;
            let name = state.clients[index].client.name.clone();
            let reviewed = state.permission_changes[&client_id]
                .reviewed
                .clone()
                .ok_or("Review the permission changes before approving them.")?;
            self.replace_client(&mut state, index, name, reviewed)?;
        }
        let change = state
            .permission_changes
            .get_mut(&client_id)
            .expect("pending request");
        change.request.state = if approved {
            RequestState::Approved
        } else {
            RequestState::Denied
        };
        change.reviewed = None;
        Ok(())
    }

    fn replace_client(
        &self,
        state: &mut ClientState,
        index: usize,
        name: String,
        access: ReviewedPermissions,
    ) -> Result<(), String> {
        let previous = &state.clients[index];
        if name == previous.client.name
            && same_items(&access.scopes, &previous.client.scopes)
            && same_items(&access.directories, &previous.directories)
        {
            return Ok(());
        }
        let restricted = previous
            .client
            .scopes
            .iter()
            .any(|scope| !access.scopes.contains(scope))
            || previous
                .directories
                .iter()
                .any(|directory| !access.directories.contains(directory));
        let next = ClientGrant {
            client: Client {
                name,
                scopes: access.scopes,
                directories: directory_names(&access.directories),
                revision: previous
                    .client
                    .revision
                    .checked_add(1)
                    .ok_or("Invalid MCP client revision.")?,
                id: previous.client.id.clone(),
            },
            key_hash: previous.key_hash,
            directories: access.directories,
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

fn review(id: &str, permissions: &ReviewedPermissions) -> PermissionReview {
    PermissionReview {
        id: id.into(),
        scopes: permissions.scopes.clone(),
        directories: directory_names(&permissions.directories),
    }
}
