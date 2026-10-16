use super::ParserConfig;

#[test]
fn terminal_parser_config_round_trips_as_a_first_class_mode() {
    let parser: ParserConfig = serde_json::from_str(r#"{"id":"terminal"}"#)
        .expect("terminal parser config should deserialize");
    assert!(matches!(parser, ParserConfig::Terminal));

    let value = serde_json::to_value(parser).expect("terminal parser config should serialize");
    assert_eq!(value, serde_json::json!({ "id": "terminal" }));
}
