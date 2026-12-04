use super::*;

#[test]
fn an_exact_flash_port_does_not_fall_back_to_another_bootloader() {
    let mut ports = vec!["COM65".to_string(), "COM23".to_string()];
    prefer_flash_port(&mut ports, "COM17", true);
    assert_eq!(ports, vec!["COM17"]);

    let mut ports = vec!["COM65".to_string(), "COM23".to_string()];
    prefer_flash_port(&mut ports, "COM23", false);
    assert_eq!(ports, vec!["COM23", "COM65"]);
}
