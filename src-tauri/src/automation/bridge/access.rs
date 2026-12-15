//! Native tools that let a client holding the access scope manage MCP credentials.
use super::*;
use serde_json::json;

#[derive(Clone, Copy)]
pub(super) enum AccessTool {
    List,
    Create,
    Update,
    Revoke,
    Decide,
}

impl AccessTool {
    const ALL: [Self; 5] = [
        Self::List,
        Self::Create,
        Self::Update,
        Self::Revoke,
        Self::Decide,
    ];

    fn name(self) -> &'static str {
        match self {
            Self::List => "access_client_list",
            Self::Create => "access_client_create",
            Self::Update => "access_client_update",
            Self::Revoke => "access_client_revoke",
            Self::Decide => "access_request_decide",
        }
    }

    pub(super) fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|tool| tool.name() == name)
    }

    fn definition(self) -> ToolDefinition {
        let client_id = json!({"type": "string", "minLength": 1, "maxLength": 64});
        let scopes = json!({"type": "array", "uniqueItems": true, "items": {"enum": SCOPES}});
        let name = json!({"type": "string", "minLength": 1, "maxLength": 120});
        let (description, annotations, properties, required) = match self {
            Self::List => (
                "List MCP credentials, their scopes and pending permission requests. callerId identifies your own credential.",
                ToolAnnotations::new().read_only(true),
                json!({}),
                json!([]),
            ),
            Self::Create => (
                "Create an MCP credential. Omit scopes to grant every scope. The token is returned only once; send it as a Bearer Authorization header to this same endpoint.",
                ToolAnnotations::new()
                    .read_only(false)
                    .destructive(false)
                    .idempotent(false),
                json!({"name": name, "scopes": scopes}),
                json!(["name"]),
            ),
            Self::Update => (
                "Rename a credential or replace its scope list. The credential keeps its token. Removing scopes cancels that client's running calls.",
                ToolAnnotations::new()
                    .read_only(false)
                    .destructive(true)
                    .idempotent(true),
                json!({"clientId": client_id, "name": name, "scopes": scopes}),
                json!(["clientId"]),
            ),
            Self::Revoke => (
                "Revoke a credential, including your own. Its token stops working immediately.",
                ToolAnnotations::new()
                    .read_only(false)
                    .destructive(true)
                    .idempotent(true),
                json!({"clientId": client_id}),
                json!(["clientId"]),
            ),
            Self::Decide => (
                "Approve or deny a pending client_request_permissions request.",
                ToolAnnotations::new()
                    .read_only(false)
                    .destructive(false)
                    .idempotent(false),
                json!({"requestId": {"type": "string", "minLength": 1, "maxLength": 32}, "approved": {"type": "boolean"}}),
                json!(["requestId", "approved"]),
            ),
        };
        let schema = json!({
            "type": "object",
            "additionalProperties": false,
            "properties": properties,
            "required": required,
        });
        ToolDefinition {
            name: self.name().into(),
            description: description.into(),
            scope: Some(Scope::Access),
            annotations: Some(annotations.open_world(false)),
            input_schema: schema
                .as_object()
                .expect("access tool object schema")
                .clone(),
        }
    }
}

pub(super) fn access_tools() -> impl Iterator<Item = ToolDefinition> {
    AccessTool::ALL.into_iter().map(AccessTool::definition)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AccessArguments {
    client_id: Option<String>,
    name: Option<String>,
    scopes: Option<Vec<Scope>>,
    request_id: Option<String>,
    approved: Option<bool>,
}

impl Bridge {
    pub(super) fn handle_access_tool(
        &self,
        tool: AccessTool,
        caller_id: &str,
        arguments: JsonObject,
    ) -> Result<CallToolResult, String> {
        let args: AccessArguments = serde_json::from_value(Value::Object(arguments))
            .map_err(|error| format!("Invalid {} arguments: {error}", tool.name()))?;
        let result = match tool {
            AccessTool::List => {
                let (clients, requests) = self.access_status();
                return Ok(tool_result(json!({
                    "callerId": caller_id,
                    "clients": clients,
                    "permissionRequests": requests,
                })));
            }
            AccessTool::Create => {
                let name = args.name.ok_or("Provide a client name.")?;
                let scopes = args.scopes.unwrap_or_else(|| SCOPES.to_vec());
                self.grant(name, scopes)
                    .map(|granted| json!({"client": granted.client, "token": granted.token}))
            }
            AccessTool::Update => {
                let id = args.client_id.ok_or("Provide a clientId.")?;
                self.current_client(&id).and_then(|current| {
                    self.update_client(
                        &id,
                        current.revision,
                        args.name.unwrap_or(current.name),
                        args.scopes.unwrap_or(current.scopes),
                    )?;
                    Ok(json!({"client": self.current_client(&id)?}))
                })
            }
            AccessTool::Revoke => {
                let id = args.client_id.ok_or("Provide a clientId.")?;
                self.current_client(&id)
                    .and_then(|_| self.revoke(&id))
                    .map(|()| json!({"clientId": id, "revoked": true}))
            }
            AccessTool::Decide => {
                let id = args.request_id.ok_or("Provide a requestId.")?;
                let approved = args.approved.ok_or("Specify whether to approve.")?;
                self.decide_permission_request(&id, approved)
                    .map(|()| json!({"requestId": id, "approved": approved}))
            }
        };
        Ok(match result {
            Ok(value) => {
                let _ = (self.emit)(BridgeEvent::AccessChanged);
                tool_result(value)
            }
            Err(error) => tool_error(error),
        })
    }

    fn current_client(&self, id: &str) -> Result<Client, String> {
        self.state()
            .clients
            .iter()
            .find(|grant| grant.client.id == id)
            .map(|grant| grant.client.clone())
            .ok_or_else(|| "No MCP credential has this clientId.".into())
    }
}
