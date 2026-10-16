use super::*;

#[test]
fn a_device_command_never_implicitly_broadcasts_to_multiple_peers() {
    let a = TransportPeer {
        id: "a".into(),
        addr: "127.0.0.1:1001".into(),
    };
    let b = TransportPeer {
        id: "b".into(),
        addr: "127.0.0.1:1002".into(),
    };
    assert!(protocol_targets(vec![a.clone(), b.clone()], None).is_err());
    assert_eq!(
        protocol_targets(vec![a.clone(), b.clone()], Some("b")).unwrap(),
        vec![b]
    );
    assert_eq!(protocol_targets(vec![a.clone()], None).unwrap(), vec![a]);
}
