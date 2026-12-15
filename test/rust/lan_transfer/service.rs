use super::*;
use browser_download::DownloadPhase;
use http::{bytes_body, request, short_call, DIGEST_HEADER};
use http_body_util::BodyExt;
use hyper::body::{Bytes, Frame};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{header, Method};
use hyper_util::rt::TokioIo;
use manifest::Entry;
use sha2::{Digest, Sha256};
use std::convert::Infallible;
use std::fs;
use std::io::{Cursor, Read};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use transfer::TransferProgress;

fn service(name: &str) -> Arc<TransferService> {
    TransferService::new(random_id().unwrap(), name.into(), None, None)
}

async fn address(receiver: &Arc<TransferService>) -> SocketAddrV4 {
    SocketAddrV4::new(
        Ipv4Addr::LOCALHOST,
        receiver.ensure_listener().await.unwrap(),
    )
}

async fn wait_until<T>(service: &TransferService, mut read: impl FnMut() -> Option<T>) -> T {
    tokio::time::timeout(Duration::from_secs(12), async {
        loop {
            let changed = service.notify.notified();
            if let Some(value) = read() {
                return value;
            }
            changed.await;
        }
    })
    .await
    .expect("transfer state did not arrive")
}

#[tokio::test]
async fn two_services_wait_for_approval_and_transfer_a_folder() {
    let sender = service("Sender");
    let receiver = service("Receiver");
    assert!(receiver.status().receiving);
    let source = tempfile::tempdir().unwrap();
    let destination = tempfile::tempdir().unwrap();
    let folder = source.path().join("试飞");
    fs::create_dir_all(folder.join("empty")).unwrap();
    let data = vec![0x55; 768 * 1024];
    fs::write(folder.join("data.bin"), &data).unwrap();
    fs::write(folder.join("zero"), []).unwrap();

    sender
        .send(
            address(&receiver).await,
            Some("Receiver".into()),
            vec![folder.clone()],
            None,
        )
        .await
        .unwrap();
    let incoming = wait_until(&receiver, || {
        receiver.state.lock().unwrap().incoming.first().cloned()
    })
    .await;
    assert_eq!(incoming.view().phase, Phase::Pending);
    assert_eq!(incoming.view().peer, "Sender");
    assert_eq!(incoming.view().file_count, 2);
    assert!(incoming.decision().token.is_none());
    assert_eq!(fs::read_dir(destination.path()).unwrap().count(), 0);

    incoming.approve(destination.path().into()).await.unwrap();
    let sent = wait_until(&sender, || {
        sender
            .status()
            .transfers
            .into_iter()
            .next()
            .filter(|job| !job.phase.active())
    })
    .await;
    assert_eq!(sent.phase, Phase::Complete, "{:?}", sent.error);
    assert_eq!(sent.files_done, 2);
    let received = incoming.view();
    assert_eq!(received.phase, Phase::Complete);
    assert_eq!(received.bytes, data.len() as u64);
    let received = received.destination.unwrap().join("试飞");
    assert_eq!(fs::read(received.join("data.bin")).unwrap(), data);
    assert_eq!(fs::metadata(received.join("zero")).unwrap().len(), 0);
    assert!(received.join("empty").is_dir());
    assert_eq!(fs::read_dir(received).unwrap().count(), 3);
    sender.shutdown();
    receiver.shutdown();
}

#[tokio::test]
async fn sender_tracks_receiver_progress_and_waits_for_save_confirmation() {
    let sender = service("Sender");
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, listener.local_addr().unwrap().port());
    let source = tempfile::tempdir().unwrap();
    let file = source.path().join("data.bin");
    let length = 1024 * 1024;
    fs::File::create(&file).unwrap().set_len(length).unwrap();

    let received = Arc::new(AtomicU64::new(0));
    let body_read = Arc::new(Notify::new());
    let saved = Arc::new(Notify::new());
    let receiver = {
        let (received, body_read, saved) = (received.clone(), body_read.clone(), saved.clone());
        tokio::spawn(async move {
            let mut connections = tokio::task::JoinSet::new();
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let (received, body_read, saved) =
                    (received.clone(), body_read.clone(), saved.clone());
                connections.spawn(async move {
                    let handler =
                        service_fn(|request: hyper::Request<hyper::body::Incoming>| async {
                            let response = match *request.method() {
                                Method::POST => http::text(StatusCode::ACCEPTED, ""),
                                Method::GET => http::text(
                                    StatusCode::OK,
                                    serde_json::json!({
                                        "phase": "running",
                                        "token": "test-token",
                                        "receivedBytes": received.load(Ordering::Relaxed),
                                    })
                                    .to_string(),
                                ),
                                Method::PUT => {
                                    // A receiver without `trailerDigest` gets the digest first.
                                    assert!(request.headers().contains_key(DIGEST_HEADER));
                                    assert!(!request.headers().contains_key(header::TRAILER));
                                    let body = request.into_body().collect().await.unwrap();
                                    assert_eq!(body.to_bytes().len() as u64, length);
                                    body_read.notify_one();
                                    saved.notified().await;
                                    http::text(StatusCode::NO_CONTENT, "")
                                }
                                _ => unreachable!(),
                            };
                            Ok::<_, Infallible>(response)
                        });
                    http1::Builder::new()
                        .keep_alive(false)
                        .serve_connection(TokioIo::new(stream), handler)
                        .await
                        .unwrap();
                });
                while connections.try_join_next().is_some() {}
            }
        })
    };

    sender.send(address, None, vec![file], None).await.unwrap();
    tokio::time::timeout(Duration::from_secs(12), body_read.notified())
        .await
        .expect("receiver did not obtain the HTTP body");
    assert_eq!(sender.status().transfers[0].bytes, 0);

    received.store(length / 2, Ordering::Relaxed);
    let partial = wait_until(&sender, || {
        sender
            .status()
            .transfers
            .into_iter()
            .next()
            .filter(|job| job.bytes == length / 2)
    })
    .await;
    assert_eq!(partial.phase, Phase::Running);
    assert_eq!(partial.files_done, 0);
    assert_eq!(partial.progress, TransferProgress::Transferring);

    received.store(length, Ordering::Relaxed);
    let waiting = wait_until(&sender, || {
        sender
            .status()
            .transfers
            .into_iter()
            .next()
            .filter(|job| job.bytes == length)
    })
    .await;
    assert_eq!(waiting.phase, Phase::Running);
    assert_eq!(waiting.files_done, 0);
    assert_eq!(waiting.progress, TransferProgress::Saving);

    saved.notify_one();
    let complete = wait_until(&sender, || {
        sender
            .status()
            .transfers
            .into_iter()
            .next()
            .filter(|job| !job.phase.active())
    })
    .await;
    assert_eq!(complete.phase, Phase::Complete, "{:?}", complete.error);
    assert_eq!(complete.bytes, length);
    assert_eq!(complete.files_done, 1);
    sender.shutdown();
    receiver.abort();
}

#[tokio::test]
async fn checksums_and_tokens_gate_writes_and_retries_preserve_completed_files() {
    let receiver = service("Receiver");
    let address = address(&receiver).await;
    let destination = tempfile::tempdir().unwrap();
    let id = random_id().unwrap();
    let offer = Offer {
        id: id.clone(),
        sender: "Sender".into(),
        entries: vec![
            Entry::File {
                path: "a.txt".into(),
                size: 4,
            },
            Entry::File {
                path: "b.txt".into(),
                size: 4,
            },
        ],
        sender_id: None,
        reply_port: None,
    };
    let post = || {
        request(address, Method::POST, "/v1/offers")
            .body(bytes_body(serde_json::to_vec(&offer).unwrap()))
            .unwrap()
    };
    assert_eq!(
        short_call(address, post()).await.unwrap().code,
        StatusCode::ACCEPTED
    );
    assert_eq!(
        short_call(address, post()).await.unwrap().code,
        StatusCode::ACCEPTED
    );
    assert_eq!(receiver.status().transfers.len(), 1);

    let upload = |index, token: &str, checked: &[u8]| {
        request(
            address,
            Method::PUT,
            &format!("/v1/offers/{id}/files/{index}"),
        )
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_LENGTH, 4)
        .header(DIGEST_HEADER, format!("{:x}", Sha256::digest(checked)))
        .body(bytes_body(&b"data"[..]))
        .unwrap()
    };
    assert_eq!(
        short_call(address, upload(0, "unapproved", b"data"))
            .await
            .unwrap()
            .code,
        StatusCode::FORBIDDEN
    );
    let job = receiver.incoming(&id).unwrap();
    job.approve(destination.path().into()).await.unwrap();
    let folder = job.view().destination.unwrap();
    let token = job.decision().token.unwrap();
    assert_eq!(
        short_call(address, upload(0, &token, b"oops"))
            .await
            .unwrap()
            .code,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
    assert_eq!(job.view().bytes, 0);
    assert_eq!(
        short_call(address, upload(0, &token, b"data"))
            .await
            .unwrap()
            .code,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        short_call(address, upload(0, &token, b"data"))
            .await
            .unwrap()
            .code,
        StatusCode::NO_CONTENT
    );
    assert_eq!(job.view().files_done, 1);

    assert!(job.cancel(Phase::Cancelled));
    assert_eq!(
        short_call(address, upload(1, &token, b"data"))
            .await
            .unwrap()
            .code,
        StatusCode::FORBIDDEN
    );
    assert_eq!(fs::read(folder.join("a.txt")).unwrap(), b"data");
    assert!(!folder.join("b.txt").exists());
    receiver.shutdown();
}

#[tokio::test]
async fn trailer_digests_are_verified_after_the_body_and_on_retries() {
    let receiver = service("Receiver");
    let address = address(&receiver).await;
    let destination = tempfile::tempdir().unwrap();
    let id = random_id().unwrap();
    let offer = Offer {
        id: id.clone(),
        sender: "Sender".into(),
        entries: ["a.txt", "b.txt"]
            .map(|path| Entry::File {
                path: path.into(),
                size: 4,
            })
            .into(),
        sender_id: None,
        reply_port: None,
    };
    let post = request(address, Method::POST, "/v1/offers")
        .body(bytes_body(serde_json::to_vec(&offer).unwrap()))
        .unwrap();
    assert_eq!(
        short_call(address, post).await.unwrap().code,
        StatusCode::ACCEPTED
    );
    let job = receiver.incoming(&id).unwrap();
    job.approve(destination.path().into()).await.unwrap();
    let folder = job.view().destination.unwrap();
    let token = job.decision().token.unwrap();
    assert!(job.decision().trailer_digest);

    let upload = |index, data: &'static [u8], checked: Option<&[u8]>, declared: bool| {
        let mut frames = vec![Ok(Frame::data(Bytes::from_static(data)))];
        if let Some(checked) = checked {
            let mut trailers = header::HeaderMap::new();
            trailers.insert(
                DIGEST_HEADER,
                format!("{:x}", Sha256::digest(checked)).parse().unwrap(),
            );
            frames.push(Ok(Frame::trailers(trailers)));
        }
        let builder = request(
            address,
            Method::PUT,
            &format!("/v1/offers/{id}/files/{index}"),
        )
        .header(header::AUTHORIZATION, format!("Bearer {token}"));
        let builder = if declared {
            builder.header(header::TRAILER, DIGEST_HEADER)
        } else {
            builder
        };
        builder
            .body(http::frame_body(futures_util::stream::iter(frames)))
            .unwrap()
    };
    let code = |request| async { short_call(address, request).await.unwrap().code };

    assert_eq!(
        code(upload(0, b"data", Some(b"data"), false)).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        code(upload(0, b"data", Some(b"oops"), true)).await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        code(upload(0, b"data", None, true)).await,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        code(upload(0, b"data!", Some(b"data!"), true)).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
    assert_eq!(job.view().bytes, 0);

    assert_eq!(
        code(upload(0, b"data", Some(b"data"), true)).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(job.view().files_done, 1);
    // A retry is checked against the saved file once its trailer arrives.
    assert_eq!(
        code(upload(0, b"data", Some(b"data"), true)).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        code(upload(0, b"datb", Some(b"datb"), true)).await,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(job.view().files_done, 1);
    assert_eq!(job.view().bytes, 4);
    assert_eq!(fs::read(folder.join("a.txt")).unwrap(), b"data");
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
    receiver.shutdown();
}

#[tokio::test]
async fn retry_sends_remaining_files_without_reopening_ones_already_confirmed() {
    let sender = service("Sender");
    let receiver = service("Receiver");
    let sources = tempfile::tempdir().unwrap();
    let destination = tempfile::tempdir().unwrap();
    let first = sources.path().join("first");
    let second = sources.path().join("second");
    fs::write(&first, b"one").unwrap();
    fs::write(&second, b"two").unwrap();
    sender
        .send(
            address(&receiver).await,
            None,
            vec![first.clone(), second.clone()],
            None,
        )
        .await
        .unwrap();

    let incoming = wait_until(&receiver, || {
        receiver.state.lock().unwrap().incoming.first().cloned()
    })
    .await;
    fs::remove_file(&second).unwrap();
    incoming.approve(destination.path().into()).await.unwrap();
    let failed = wait_until(&sender, || {
        sender
            .status()
            .transfers
            .into_iter()
            .find(|job| job.phase == Phase::Failed)
    })
    .await;
    assert_eq!(failed.files_done, 1);
    assert!(failed.retry);
    fs::remove_file(first).unwrap();
    fs::write(second, b"two").unwrap();

    sender.retry(&failed.id).await.unwrap();
    let sent = wait_until(&sender, || {
        sender
            .status()
            .transfers
            .into_iter()
            .find(|job| !job.phase.active())
    })
    .await;
    assert_eq!(sent.phase, Phase::Complete, "{:?}", sent.error);
    let folder = incoming.view().destination.unwrap();
    assert_eq!(fs::read(folder.join("first")).unwrap(), b"one");
    assert_eq!(fs::read(folder.join("second")).unwrap(), b"two");
    sender.shutdown();
    receiver.shutdown();
}

#[tokio::test]
async fn ordinary_http_download_receives_a_valid_zip_and_can_be_revoked() {
    let server = service("Sender");
    let address = address(&server).await;
    let source = tempfile::tempdir().unwrap();
    let folder = source.path().join("Flight");
    fs::create_dir_all(folder.join("empty")).unwrap();
    fs::write(folder.join("数据.txt"), b"payload").unwrap();
    let share = publish_share(&server, address, folder);
    assert!(share.view.qr_rows.len() >= 21);
    let path = format!("/download/{}", share.token);

    let browser_get = || {
        hyper::Request::builder()
            .uri(&path)
            .header(header::HOST, address.to_string())
            .body(bytes_body(""))
            .unwrap()
    };
    let reply = short_call(address, browser_get()).await.unwrap();
    assert_eq!(reply.code, StatusCode::OK);
    let bytes = reply.body.len() as u64;
    let mut zip = zip::ZipArchive::new(Cursor::new(reply.body)).unwrap();
    assert!(zip.by_name("Flight/empty/").unwrap().is_dir());
    let mut text = String::new();
    zip.by_name("Flight/数据.txt")
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    assert_eq!(text, "payload");

    let download = wait_until(&server, || {
        server
            .status()
            .browser_downloads
            .into_iter()
            .find(|job| job.phase == DownloadPhase::Sent)
    })
    .await;
    assert_eq!(download.bytes, bytes);
    assert_eq!(download.total_bytes, None);
    assert_eq!(download.address, Ipv4Addr::LOCALHOST);

    server.stop_share(2, true).await;
    assert_eq!(
        short_call(address, browser_get()).await.unwrap().code,
        StatusCode::NOT_FOUND
    );
    server.shutdown();
}

fn publish_share(server: &TransferService, address: SocketAddrV4, path: PathBuf) -> Arc<Share> {
    let selection = Selection::scan(vec![path]).unwrap();
    let mut state = server.state.lock().unwrap();
    let share =
        Arc::new(Share::new(address, selection, 1, state.browser_stop.child_token()).unwrap());
    state.share = Some(share.clone());
    state.share_revision = 1;
    share
}

#[tokio::test]
async fn browser_download_remains_visible_when_link_is_replaced_and_reports_disconnect() {
    let server = service("Sender");
    let address = address(&server).await;
    let source = tempfile::tempdir().unwrap();
    let file = source.path().join("large.dat");
    let size = 64 * 1024 * 1024;
    fs::File::create(&file).unwrap().set_len(size).unwrap();
    let share = publish_share(&server, address, file.clone());
    let path = format!("/download/{}", share.token);
    let mut browser = tokio::net::TcpStream::connect(address).await.unwrap();
    browser
        .write_all(format!("GET {path} HTTP/1.1\r\nHost: {address}\r\n\r\n").as_bytes())
        .await
        .unwrap();
    let mut buffer = [0; 4096];
    let read = browser.read(&mut buffer).await.unwrap();
    assert!(std::str::from_utf8(&buffer[..read])
        .unwrap()
        .starts_with("HTTP/1.1 200"));

    server.stop_share(2, false).await;
    assert_eq!(
        server.status().browser_downloads[0].phase,
        DownloadPhase::Sending
    );
    assert!(server.status().share.is_none());
    server
        .share(Ipv4Addr::LOCALHOST, vec![file], 1)
        .await
        .unwrap();
    assert!(server.status().share.is_none());
    drop(browser);
    let download = wait_until(&server, || {
        server
            .status()
            .browser_downloads
            .into_iter()
            .find(|job| job.phase != DownloadPhase::Sending)
    })
    .await;
    assert_eq!(download.phase, DownloadPhase::Interrupted);
    assert_eq!(download.total_bytes, Some(size));
    assert!(download.bytes < size);
    server.shutdown();
}

#[tokio::test]
async fn default_listener_starts_and_pause_persists() {
    let settings = tempfile::tempdir().unwrap();
    let path = settings.path().join("enabled");
    let server = TransferService::new(
        random_id().unwrap(),
        "Receiver".into(),
        Some(path.clone()),
        None,
    );
    let worker = tokio::spawn(server.clone().run());
    let port = wait_until(&server, || server.status().port).await;
    assert!(server.status().receiving);
    server.set_receiving(false).await.unwrap();
    assert!(server.status().port.is_none());
    assert_eq!(fs::read_to_string(&path).unwrap().trim(), "off");
    server.shutdown();
    worker.await.unwrap();

    let restored = TransferService::new(random_id().unwrap(), "Receiver".into(), Some(path), None);
    let worker = tokio::spawn(restored.clone().run());
    wait_until(&restored, || (!restored.status().receiving).then_some(())).await;
    assert!(restored.status().port.is_none());
    assert_ne!(port, 0);
    restored.shutdown();
    worker.await.unwrap();
}

#[tokio::test]
#[ignore = "requires a multicast-capable IPv4 interface"]
async fn discovers_the_native_listener_and_removes_it_when_paused() {
    let sender = service("Discovery test sender");
    let receiver = service("Discovery test receiver");
    let sender_worker = tokio::spawn(sender.clone().run());
    let receiver_worker = tokio::spawn(receiver.clone().run());
    let device = wait_until(&sender, || {
        sender
            .status()
            .contacts
            .into_iter()
            .find(|item| item.id == receiver.id)
    })
    .await;
    assert_eq!(device.device_name, receiver.name);
    assert!(device.chat && device.online && !device.saved);
    let listening = receiver.status();
    assert!(device
        .addresses
        .iter()
        .all(|address| Some(address.port()) == listening.port));

    receiver.set_receiving(false).await.unwrap();
    wait_until(&sender, || {
        sender
            .status()
            .contacts
            .iter()
            .all(|item| item.id != receiver.id)
            .then_some(())
    })
    .await;
    sender.shutdown();
    receiver.shutdown();
    sender_worker.await.unwrap();
    receiver_worker.await.unwrap();
}
