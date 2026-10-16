use super::*;

#[test]
fn failed_port_is_backed_off_without_delaying_a_new_port() {
    let now = Instant::now();
    let mut backoff = ProbeBackoff::default();

    assert!(backoff.should_probe("COM65", now));
    backoff.record_failure("COM65", now);

    assert!(!backoff.should_probe("COM65", now + Duration::from_millis(50)));
    assert!(backoff.should_probe("COM23", now + Duration::from_millis(50)));
    assert!(backoff.should_probe("COM65", now + PROBE_BACKOFF_BASE));
}

#[test]
fn newly_enumerated_ports_are_probed_before_known_ports() {
    let known = HashSet::from(["COM65".to_string()]);
    let mut ports = vec!["COM65".to_string(), "COM23".to_string()];

    prioritize_new_ports(&mut ports, &known);

    assert_eq!(ports, vec!["COM23", "COM65"]);
}
