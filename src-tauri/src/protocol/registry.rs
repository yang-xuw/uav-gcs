use crate::protocol::ProtocolAdapter;
use crate::session::types::{ParserCapabilities, ParserDescriptor};

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/// Returns descriptors for all registered protocol adapters.
pub fn list_parsers() -> Vec<ParserDescriptor> {
    vec![
        ParserDescriptor {
            id: "raw".into(),
            display_name: "Raw".into(),
            capabilities: ParserCapabilities {
                decoded_view: false,
                numeric_channels: false,
                protocol_panel: None,
                tx_templates: false,
            },
            default_options: None,
        },
        ParserDescriptor {
            id: "terminal".into(),
            display_name: "Terminal".into(),
            capabilities: ParserCapabilities {
                decoded_view: false,
                numeric_channels: false,
                protocol_panel: None,
                tx_templates: false,
            },
            default_options: None,
        },
        ParserDescriptor {
            id: "mavlink".into(),
            display_name: "MAVLink".into(),
            capabilities: ParserCapabilities {
                decoded_view: true,
                numeric_channels: true,
                protocol_panel: Some("mavlink-flight".into()),
                tx_templates: true,
            },
            default_options: None,
        },
        ParserDescriptor {
            id: "line-csv".into(),
            display_name: "Line CSV".into(),
            capabilities: ParserCapabilities {
                decoded_view: true,
                numeric_channels: true,
                protocol_panel: None,
                tx_templates: false,
            },
            default_options: None,
        },
        ParserDescriptor {
            id: "hlog".into(),
            display_name: "HLOG".into(),
            capabilities: ParserCapabilities {
                decoded_view: true,
                numeric_channels: true,
                protocol_panel: None,
                tx_templates: false,
            },
            default_options: None,
        },
        ParserDescriptor {
            id: "ulg".into(),
            display_name: "ULG".into(),
            capabilities: ParserCapabilities {
                decoded_view: true,
                numeric_channels: true,
                protocol_panel: None,
                tx_templates: false,
            },
            default_options: None,
        },
    ]
}

/// Instantiate a protocol adapter by id.
pub fn create_parser(id: &str) -> Result<Box<dyn ProtocolAdapter>, String> {
    match id {
        "raw" | "terminal" => Ok(Box::new(super::raw::RawAdapter)),
        "mavlink" => Ok(Box::new(super::mavlink::MavlinkAdapter::new())),
        "line-csv" => Ok(Box::new(super::line_csv::LineCsvAdapter::new())),
        "hlog" => Ok(Box::new(super::hlog::HlogAdapter::new())),
        "ulg" => Ok(Box::new(super::ulg::UlgAdapter::new())),
        other => Err(format!("Unknown parser id: {}", other)),
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_parsers_returns_all() {
        let parsers = list_parsers();
        assert!(parsers.iter().any(|p| p.id == "raw"));
        let terminal = parsers
            .iter()
            .find(|parser| parser.id == "terminal")
            .expect("terminal parser should be registered");
        assert_eq!(terminal.display_name, "Terminal");
        assert!(!terminal.capabilities.decoded_view);
        assert!(!terminal.capabilities.numeric_channels);
        assert!(terminal.capabilities.protocol_panel.is_none());
        assert!(!terminal.capabilities.tx_templates);
        assert!(parsers.iter().any(|p| p.id == "mavlink"));
        assert!(parsers.iter().any(|p| p.id == "line-csv"));
        assert!(parsers.iter().any(|p| p.id == "hlog"));
        assert!(parsers.iter().any(|p| p.id == "ulg"));
    }

    #[test]
    fn create_raw_parser() {
        let adapter = create_parser("raw");
        assert!(adapter.is_ok());
    }

    #[test]
    fn create_terminal_parser() {
        let adapter = create_parser("terminal");
        assert!(adapter.is_ok());
    }

    #[test]
    fn create_mavlink_parser() {
        let adapter = create_parser("mavlink");
        assert!(adapter.is_ok());
    }

    #[test]
    fn create_hlog_parser() {
        let adapter = create_parser("hlog");
        assert!(adapter.is_ok());
    }

    #[test]
    fn create_line_csv_parser() {
        let adapter = create_parser("line-csv");
        assert!(adapter.is_ok());
    }

    #[test]
    fn create_ulg_parser() {
        let adapter = create_parser("ulg");
        assert!(adapter.is_ok());
    }

    #[test]
    fn create_unknown_parser_fails() {
        let adapter = create_parser("nonexistent");
        assert!(adapter.is_err());
    }
}
