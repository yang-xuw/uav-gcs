use super::*;
use serde_json::json;

pub(super) const GUIDE_TOOL: &str = "guide";

/// The usage guide for MCP clients, maintained as a repository document.
const GUIDE: &str = include_str!("../../../../md/mcp-guide.md");

/// The guide's introduction, before its first section, sent as the server instructions
/// that clients place in the model's context when they connect.
pub(in crate::automation) fn server_instructions() -> &'static str {
    GUIDE.split("\n## ").next().unwrap_or(GUIDE).trim_end()
}

pub(super) fn guide_tool() -> ToolDefinition {
    ToolDefinition {
        name: GUIDE_TOOL.into(),
        description: "Read the uav-gcs automation guide: identifiers, tasks and files, and the workflows for logs, plots, MAVLink devices, firmware, LAN Transfer and permissions.".into(),
        scope: None,
        annotations: Some(ToolAnnotations::new().read_only(true).open_world(false)),
        input_schema: json!({"type": "object", "additionalProperties": false, "properties": {}})
            .as_object()
            .expect("guide tool object schema")
            .clone(),
    }
}

pub(super) fn guide_result() -> CallToolResult {
    CallToolResult::success(vec![ContentBlock::text(GUIDE)])
}
