//! Registration, source compatibility, and construction for every parser.
use crate::protocol::ProtocolAdapter;
use crate::session::types::{
    ParserCapabilities, ParserConfig, ParserDescriptor, ParserSourceKind, TransportConfig,
};

struct Registration {
    id: &'static str,
    name: &'static str,
    source: ParserSourceKind,
    extensions: &'static [&'static str],
    decoded: bool,
    numeric: bool,
    panel: Option<&'static str>,
    tx: bool,
    indexed_plot: bool,
    message_history: bool,
    create: fn() -> Box<dyn ProtocolAdapter>,
}

// Add a parser in one place; the UI consumes these descriptors over IPC.
const PARSERS: &[Registration] = &[
    Registration {
        id: "raw",
        name: "Raw",
        source: ParserSourceKind::Live,
        extensions: &[],
        decoded: false,
        numeric: false,
        panel: None,
        tx: false,
        indexed_plot: false,
        message_history: false,
        create: || Box::new(super::raw::RawAdapter),
    },
    Registration {
        id: "terminal",
        name: "Terminal",
        source: ParserSourceKind::Live,
        extensions: &[],
        decoded: false,
        numeric: false,
        panel: None,
        tx: false,
        indexed_plot: false,
        message_history: false,
        create: || Box::new(super::raw::RawAdapter),
    },
    Registration {
        id: "mavlink",
        name: "MAVLink",
        source: ParserSourceKind::Live,
        extensions: &[],
        decoded: true,
        numeric: true,
        panel: Some("mavlink-flight"),
        tx: true,
        indexed_plot: false,
        message_history: false,
        create: || Box::new(super::mavlink::MavlinkAdapter::new()),
    },
    Registration {
        id: "line-csv",
        name: "Line CSV",
        source: ParserSourceKind::Live,
        extensions: &[],
        decoded: true,
        numeric: true,
        panel: None,
        tx: false,
        indexed_plot: false,
        message_history: false,
        create: || Box::new(super::line_csv::LineCsvAdapter::new()),
    },
    Registration {
        id: "hlg",
        name: "HLG",
        source: ParserSourceKind::File,
        extensions: &["hlg"],
        decoded: true,
        numeric: true,
        panel: None,
        tx: false,
        indexed_plot: false,
        message_history: true,
        create: || Box::new(super::hlg::HlgAdapter::new()),
    },
    Registration {
        id: "hlog",
        name: "HLOG",
        source: ParserSourceKind::File,
        extensions: &["hlog"],
        decoded: true,
        numeric: true,
        panel: None,
        tx: false,
        indexed_plot: true,
        message_history: true,
        create: || Box::new(super::hlog::HlogAdapter::new()),
    },
    Registration {
        id: "ulg",
        name: "ULG",
        source: ParserSourceKind::File,
        extensions: &["ulg"],
        decoded: true,
        numeric: true,
        panel: None,
        tx: false,
        indexed_plot: false,
        message_history: true,
        create: || Box::new(super::ulg::UlgAdapter::new()),
    },
];

pub fn list_parsers() -> Vec<ParserDescriptor> {
    PARSERS
        .iter()
        .map(|parser| ParserDescriptor {
            id: parser.id.into(),
            display_name: parser.name.into(),
            source_kind: parser.source,
            file_extensions: parser.extensions.iter().map(|ext| (*ext).into()).collect(),
            capabilities: ParserCapabilities {
                decoded_view: parser.decoded,
                numeric_channels: parser.numeric,
                protocol_panel: parser.panel.map(str::to_string),
                tx_templates: parser.tx,
                indexed_plot: parser.indexed_plot,
                message_history: parser.message_history,
            },
            default_options: None,
        })
        .collect()
}

fn registration(id: &str) -> Result<&'static Registration, String> {
    PARSERS
        .iter()
        .find(|parser| parser.id == id)
        .ok_or_else(|| format!("Unknown parser id: {id}"))
}

pub fn create_parser(id: &str) -> Result<Box<dyn ProtocolAdapter>, String> {
    Ok((registration(id)?.create)())
}

pub fn validate_config(config: &ParserConfig, transport: &TransportConfig) -> Result<(), String> {
    let parser = registration(config.id())?;
    let is_file = matches!(transport, TransportConfig::File { .. });
    if is_file != (parser.source == ParserSourceKind::File) {
        return Err(format!(
            "{} parser requires {} transport",
            parser.name,
            if parser.source == ParserSourceKind::File {
                "file"
            } else {
                "live"
            }
        ));
    }
    if matches!(
        transport,
        TransportConfig::File {
            read_only: false,
            ..
        }
    ) {
        return Err("File transport must be read-only".into());
    }
    // Legacy configs may carry options. Empty/default objects remain compatible;
    // reject unsupported explicit settings instead of silently ignoring them.
    let serialized = serde_json::to_value(config).map_err(|error| error.to_string())?;
    if let Some(options) = serialized
        .get("options")
        .filter(|options| !options.is_null())
    {
        let is_empty = options
            .as_object()
            .is_some_and(|fields| fields.values().all(|value| value.is_null()));
        if !is_empty {
            return Err(format!(
                "{} parser does not support configurable options",
                parser.name
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../../test/rust/protocol/registry.rs"]
mod tests;
