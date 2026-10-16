use super::*;
use std::net::TcpListener;

#[test]
fn connects_only_after_server_accepts_socket() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let accept_thread = std::thread::spawn(move || listener.accept().unwrap());

    let transport = TcpClientTransport::open("127.0.0.1", port);

    assert!(transport.is_ok());
    let _ = accept_thread.join().unwrap();
}

#[test]
fn reports_unavailable_endpoint_with_address() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);

    let error = TcpClientTransport::open("127.0.0.1", port)
        .err()
        .expect("closed endpoint should reject the connection");

    assert!(error.contains(&format!("127.0.0.1:{}", port)));
}
