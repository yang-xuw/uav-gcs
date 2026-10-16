use super::*;

#[test]
fn every_registered_parser_has_consistent_source_metadata_and_can_be_created() {
    let parsers = list_parsers();
    let mut ids = std::collections::HashSet::new();
    for parser in parsers {
        assert!(ids.insert(parser.id.clone()));
        assert!(create_parser(&parser.id).is_ok());
        assert_eq!(
            parser.source_kind == ParserSourceKind::File,
            !parser.file_extensions.is_empty()
        );
    }
}

#[test]
fn explicit_unimplemented_options_are_rejected_instead_of_ignored() {
    let parser: ParserConfig = serde_json::from_value(serde_json::json!({
        "id": "mavlink", "options": { "allowV1": false }
    }))
    .unwrap();
    let transport = TransportConfig::TcpClient {
        host: "localhost".into(),
        port: 14550,
    };
    assert!(validate_config(&parser, &transport)
        .unwrap_err()
        .contains("options"));
}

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
    assert!(parsers.iter().any(|p| p.id == "hlg"));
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
fn create_hlg_parser() {
    let adapter = create_parser("hlg");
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
