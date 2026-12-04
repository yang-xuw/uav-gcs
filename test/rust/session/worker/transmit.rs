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

#[test]
fn a_targeted_write_rejects_an_old_peer_incarnation() {
    let peer = TransportPeer {
        id: "a".into(),
        addr: "127.0.0.1:1001".into(),
    };
    let peers = HashMap::from([(
        peer.id.clone(),
        WorkerPeerState::connected(peer.clone(), 25),
    )]);
    assert!(require_peer_incarnation(&peers, &peer.id, 24).is_err());
    assert!(require_peer_incarnation(&peers, "missing", 25).is_err());
    assert_eq!(
        require_peer_incarnation(&peers, &peer.id, 25).unwrap(),
        &peer
    );
}
