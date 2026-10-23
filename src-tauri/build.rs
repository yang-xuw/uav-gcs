fn main() {
    println!("cargo:rustc-check-cfg=cfg(feature, values(\"serde\", \"arbitrary\", \"ts-rs\"))");
    let source = std::path::Path::new("../md/param_mavlink/development.xml");
    println!("cargo:rerun-if-changed={}", source.display());
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    // Common messages already come from rust-mavlink's ArduPilot dialect.
    // Generate the private extension from the authoritative product XML only.
    let xml = std::fs::read_to_string(source)
        .expect("read Hammer parameter dialect")
        .replace("<include>common.xml</include>", "");
    let staged = out.join("hammer.xml");
    std::fs::write(&staged, xml).unwrap();
    mavlink_bindgen::generate(mavlink_bindgen::XmlDefinitions::Files(vec![staged]), &out)
        .expect("generate Hammer parameter dialect");
    std::fs::write(out.join("hammer_module.rs"), format!(
        "#[allow(unexpected_cfgs, unreachable_patterns, non_camel_case_types, non_snake_case, dead_code)] #[path = {:?}] pub mod dialect;",
        out.join("hammer.rs")
    )).unwrap();
    tauri_build::build()
}
