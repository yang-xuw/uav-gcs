use super::*;
use std::time::{Duration, Instant};

fn wait_for_peer_data(transport: &mut UdpTransport, buf: &mut [u8]) -> (usize, TransportPeer) {
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        match transport.read_event(buf).unwrap() {
            TransportReadEvent::Data {
                len,
                peer: Some(peer),
            } => return (len, peer),
            TransportReadEvent::NoData => {}
            other => panic!("unexpected UDP event: {:?}", other),
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn tracks_sources_as_peers_and_replies_to_one_peer() {
    let mut transport = UdpTransport::open("127.0.0.1", 0, None, None).unwrap();
    let server_addr = transport.socket.local_addr().unwrap();
    let client_a = StdUdpSocket::bind("127.0.0.1:0").unwrap();
    let client_b = StdUdpSocket::bind("127.0.0.1:0").unwrap();
    client_a
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    client_b
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();

    client_a.send_to(b"a", server_addr).unwrap();
    client_b.send_to(b"b", server_addr).unwrap();

    let mut buf = [0u8; 8];
    let (first_len, first_peer) = wait_for_peer_data(&mut transport, &mut buf);
    let first_data = buf[..first_len].to_vec();
    let (second_len, second_peer) = wait_for_peer_data(&mut transport, &mut buf);
    let second_data = buf[..second_len].to_vec();

    assert_ne!(first_peer.id, second_peer.id);
    assert!(first_data == b"a" || first_data == b"b");
    assert!(second_data == b"a" || second_data == b"b");

    let target_peer = if first_data == b"a" {
        first_peer
    } else {
        second_peer
    };
    transport
        .write_all_to(&TransportWriteTarget::Peer(target_peer.id), b"ok")
        .unwrap();

    let mut reply = [0u8; 2];
    client_a.recv_from(&mut reply).unwrap();
    assert_eq!(&reply, b"ok");
}

#[test]
fn broadcasts_to_known_udp_peers() {
    let mut transport = UdpTransport::open("127.0.0.1", 0, None, None).unwrap();
    let server_addr = transport.socket.local_addr().unwrap();
    let client_a = StdUdpSocket::bind("127.0.0.1:0").unwrap();
    let client_b = StdUdpSocket::bind("127.0.0.1:0").unwrap();
    client_a
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    client_b
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();

    client_a.send_to(b"a", server_addr).unwrap();
    client_b.send_to(b"b", server_addr).unwrap();

    let mut buf = [0u8; 8];
    let _ = wait_for_peer_data(&mut transport, &mut buf);
    let _ = wait_for_peer_data(&mut transport, &mut buf);

    transport
        .write_all_to(&TransportWriteTarget::Broadcast, b"ok")
        .unwrap();

    let mut reply_a = [0u8; 2];
    let mut reply_b = [0u8; 2];
    client_a.recv_from(&mut reply_a).unwrap();
    client_b.recv_from(&mut reply_b).unwrap();
    assert_eq!(&reply_a, b"ok");
    assert_eq!(&reply_b, b"ok");
}

#[test]
fn reports_local_port_conflict_clearly() {
    let first = UdpTransport::open("127.0.0.1", 0, None, None).unwrap();
    let port = first.socket.local_addr().unwrap().port();
    let error = UdpTransport::open("127.0.0.1", port, None, None)
        .err()
        .expect("second UDP socket should not bind the same port");

    assert!(error.contains("already in use"));
    assert!(error.contains(&port.to_string()));
}
