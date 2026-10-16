use super::*;
use std::time::{Duration, Instant};

fn wait_for_data(transport: &mut TcpServerTransport, buf: &mut [u8]) -> (usize, TransportPeer) {
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        match transport.read_event(buf).unwrap() {
            TransportReadEvent::Data {
                len,
                peer: Some(peer),
            } => return (len, peer),
            TransportReadEvent::NoData
            | TransportReadEvent::PeerConnected(_)
            | TransportReadEvent::PeerDisconnected(_) => {}
            TransportReadEvent::Data { peer: None, .. } => panic!("expected peer data"),
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn accepts_client_and_exchanges_bytes() {
    let mut transport = TcpServerTransport::open("127.0.0.1", 0).unwrap();
    let addr = transport.listener.local_addr().unwrap();
    let mut client = TcpStream::connect(addr).unwrap();
    client
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    client.write_all(b"abc").unwrap();

    let mut buf = [0u8; 8];
    let (n, peer) = wait_for_data(&mut transport, &mut buf);
    assert_eq!(&buf[..n], b"abc");

    transport
        .write_all_to(&TransportWriteTarget::Peer(peer.id), b"ok")
        .unwrap();
    let mut reply = [0u8; 2];
    client.read_exact(&mut reply).unwrap();
    assert_eq!(&reply, b"ok");
}

#[test]
fn reads_multiple_clients_and_broadcasts() {
    let mut transport = TcpServerTransport::open("127.0.0.1", 0).unwrap();
    let addr = transport.listener.local_addr().unwrap();
    let mut client_a = TcpStream::connect(addr).unwrap();
    let mut client_b = TcpStream::connect(addr).unwrap();
    client_a
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    client_b
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();

    client_a.write_all(b"a").unwrap();
    client_b.write_all(b"b").unwrap();

    let mut buf = [0u8; 8];
    let (first_len, first_peer) = wait_for_data(&mut transport, &mut buf);
    let first_data = buf[..first_len].to_vec();
    let (second_len, second_peer) = wait_for_data(&mut transport, &mut buf);
    let second_data = buf[..second_len].to_vec();

    assert_ne!(first_peer.id, second_peer.id);
    assert!(first_data == b"a" || first_data == b"b");
    assert!(second_data == b"a" || second_data == b"b");
    assert_ne!(first_data, second_data);

    transport
        .write_all_to(&TransportWriteTarget::Broadcast, b"ok")
        .unwrap();

    let mut reply_a = [0u8; 2];
    let mut reply_b = [0u8; 2];
    client_a.read_exact(&mut reply_a).unwrap();
    client_b.read_exact(&mut reply_b).unwrap();
    assert_eq!(&reply_a, b"ok");
    assert_eq!(&reply_b, b"ok");
}

#[test]
fn reports_port_conflict_clearly() {
    let first = TcpServerTransport::open("127.0.0.1", 0).unwrap();
    let port = first.listener.local_addr().unwrap().port();
    let error = TcpServerTransport::open("127.0.0.1", port)
        .err()
        .expect("second server should not bind the same port");

    assert!(error.contains("already in use"));
    assert!(error.contains(&port.to_string()));
}

#[test]
fn fragmented_two_peer_protocol_streams_survive_one_peer_reconnecting() {
    use crate::protocol::{registry, ProtocolAdapter};
    use std::collections::HashMap;
    use std::net::Shutdown;

    let mut transport = TcpServerTransport::open("127.0.0.1", 0).unwrap();
    let address = transport.listener.local_addr().unwrap();
    let mut a = TcpStream::connect(address).unwrap();
    let mut b = TcpStream::connect(address).unwrap();
    let mut parsers: HashMap<String, Box<dyn ProtocolAdapter>> = HashMap::new();
    let mut buffer = [0; 128];
    a.write_all(b"alt: 10, ").unwrap();
    let (len, first) = wait_for_data(&mut transport, &mut buffer);
    let mut parser = registry::create_parser("line-csv").unwrap();
    assert!(parser.on_rx(&buffer[..len], 0).channel_samples.is_empty());
    parsers.insert(first.id.clone(), parser);

    b.write_all(b"alt: 20, 200\n").unwrap();
    let (len, second) = wait_for_data(&mut transport, &mut buffer);
    assert_ne!(first.id, second.id);
    let mut parser = registry::create_parser("line-csv").unwrap();
    let output = parser.on_rx(&buffer[..len], 0);
    assert_eq!(output.channel_samples.len(), 2);
    assert_eq!(output.channel_samples.last().unwrap().value, 200.0);
    parsers.insert(second.id.clone(), parser);

    a.write_all(b"100\n").unwrap();
    let (len, peer) = wait_for_data(&mut transport, &mut buffer);
    assert_eq!(peer.id, first.id);
    let output = parsers.get_mut(&peer.id).unwrap().on_rx(&buffer[..len], 0);
    assert_eq!(output.channel_samples.last().unwrap().value, 100.0);

    a.shutdown(Shutdown::Both).unwrap();
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        if let TransportReadEvent::PeerDisconnected(peer) =
            transport.read_event(&mut buffer).unwrap()
        {
            assert_eq!(peer.id, first.id);
            parsers.remove(&peer.id);
            break;
        }
        assert!(
            Instant::now() < deadline,
            "peer disconnect was not observed"
        );
        std::thread::yield_now();
    }
    let mut reconnected = TcpStream::connect(address).unwrap();
    reconnected.write_all(b"alt: 30, 300\n").unwrap();
    let (len, peer) = wait_for_data(&mut transport, &mut buffer);
    assert_ne!(peer.id, first.id);
    let mut parser = registry::create_parser("line-csv").unwrap();
    assert_eq!(
        parser
            .on_rx(&buffer[..len], 0)
            .channel_samples
            .last()
            .unwrap()
            .value,
        300.0
    );
    assert!(parsers.contains_key(&second.id));

    b.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
    transport
        .write_all_to(&TransportWriteTarget::Peer(second.id), b"only-b")
        .unwrap();
    let mut reply = [0; 6];
    b.read_exact(&mut reply).unwrap();
    assert_eq!(&reply, b"only-b");
    reconnected.set_nonblocking(true).unwrap();
    assert_eq!(
        reconnected.read(&mut reply).unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}
