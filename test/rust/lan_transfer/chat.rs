use super::*;
use crate::lan_transfer::http::{bytes_body, request, short_call};
use crate::lan_transfer::manifest::Entry;
use crate::lan_transfer::transfer::Offer;
use std::future::Future;

/// The first process on a computer: records and received files share one folder.
fn first_folders(root: &Path) -> Folders {
    Folders::new(root.into(), root.into())
}

fn records_service(name: &str, records: &Path) -> Arc<TransferService> {
    folders_service(name, first_folders(records))
}

fn folders_service(name: &str, folders: Folders) -> Arc<TransferService> {
    TransferService::new(random_id().unwrap(), name.into(), None, Some(folders))
}

async fn started(name: &str, records: &Path) -> (Arc<TransferService>, SocketAddrV4) {
    start(records_service(name, records)).await
}

async fn start(service: Arc<TransferService>) -> (Arc<TransferService>, SocketAddrV4) {
    service.load_records().await;
    let port = service.ensure_listener().await.unwrap();
    tokio::spawn(service.clone().record_history());
    (service, SocketAddrV4::new(Ipv4Addr::LOCALHOST, port))
}

async fn eventually<T, F, Fut>(mut check: F) -> T
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Option<T>>,
{
    tokio::time::timeout(Duration::from_secs(12), async {
        loop {
            if let Some(value) = check().await {
                return value;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("conversation state did not arrive")
}

fn contact(service: &TransferService, id: &str) -> Option<ContactView> {
    service
        .status()
        .contacts
        .into_iter()
        .find(|contact| contact.id == id)
}

fn messages(history: &History) -> Vec<(Direction, String, Delivery)> {
    history
        .0
        .iter()
        .filter_map(|entry| match entry {
            ChatEntry::Message {
                direction,
                text,
                delivery,
                ..
            } => Some((*direction, text.clone(), *delivery)),
            ChatEntry::Transfer { .. } => None,
        })
        .collect()
}

fn transfer(history: &History) -> Option<(Direction, Option<Phase>, Option<PathBuf>)> {
    history.0.iter().find_map(|entry| match entry {
        ChatEntry::Transfer {
            direction,
            phase,
            destination,
            ..
        } => Some((*direction, *phase, destination.clone())),
        ChatEntry::Message { .. } => None,
    })
}

fn message(id: &str, direction: Direction, text: &str) -> Record {
    Record::Message {
        id: id.into(),
        direction,
        text: text.into(),
        at_ms: 1,
    }
}

#[test]
fn history_folds_to_the_latest_state_of_each_message_and_transfer() {
    let sending = HashSet::from(["retrying".to_owned()]);
    let records = vec![
        message("hello", Direction::Incoming, "hello"),
        message("hello", Direction::Incoming, "duplicate"),
        message("sent", Direction::Outgoing, "sent"),
        Record::Delivery {
            id: "sent".into(),
            delivered: true,
            at_ms: 2,
            error: None,
        },
        message("lost", Direction::Outgoing, "lost when UAV GCS closed"),
        message("retrying", Direction::Outgoing, "retrying"),
        Record::Delivery {
            id: "retrying".into(),
            delivered: false,
            at_ms: 2,
            error: Some("offline".into()),
        },
        Record::Transfer {
            id: "files".into(),
            direction: Direction::Incoming,
            at_ms: 3,
            roots: vec!["flight.ulg".into()],
            root_count: 1,
            file_count: 1,
            total_bytes: 4,
            sources: Vec::new(),
        },
        Record::TransferEnd {
            id: "files".into(),
            phase: Phase::Complete,
            at_ms: 4,
            bytes: 4,
            files_done: 1,
            destination: Some("/received/Bravo".into()),
            saved: vec!["/received/Bravo/flight (2).ulg".into()],
            error: None,
        },
        Record::Transfer {
            id: "open".into(),
            direction: Direction::Outgoing,
            at_ms: 5,
            roots: vec!["logs".into()],
            root_count: 1,
            file_count: 2,
            total_bytes: 8,
            sources: vec!["/data/logs".into()],
        },
    ];
    let history = History(fold(records, &sending));
    assert_eq!(
        messages(&history),
        [
            (Direction::Incoming, "hello".into(), Delivery::Received),
            (Direction::Outgoing, "sent".into(), Delivery::Delivered),
            (
                Direction::Outgoing,
                "lost when UAV GCS closed".into(),
                Delivery::Failed
            ),
            (Direction::Outgoing, "retrying".into(), Delivery::Sending),
        ]
    );
    let transfers = history
        .0
        .iter()
        .filter_map(|entry| match entry {
            ChatEntry::Transfer {
                id,
                phase,
                destination,
                saved,
                ..
            } => Some((id.as_str(), *phase, destination.clone(), saved.clone())),
            ChatEntry::Message { .. } => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(
        transfers,
        [
            (
                "files",
                Some(Phase::Complete),
                Some("/received/Bravo".into()),
                vec![PathBuf::from("/received/Bravo/flight (2).ulg")]
            ),
            ("open", None, None, Vec::new()),
        ]
    );
}

#[tokio::test]
async fn messages_reach_a_computer_added_by_address_and_survive_a_restart() {
    let alpha_records = tempfile::tempdir().unwrap();
    let bravo_records = tempfile::tempdir().unwrap();
    let (alpha, alpha_address) = started("Alpha", alpha_records.path()).await;
    let (bravo, bravo_address) = started("Bravo", bravo_records.path()).await;

    assert_eq!(
        alpha.add_address(alpha_address).await.unwrap_err(),
        "This address belongs to this computer."
    );
    let bravo_id = alpha.add_address(bravo_address).await.unwrap();
    assert_eq!(bravo_id, bravo.id);
    let saved = contact(&alpha, &bravo_id).unwrap();
    assert!(saved.saved && saved.chat);
    assert_eq!(saved.addresses, [bravo_address]);

    alpha
        .send_message(&bravo_id, "Hover test at 10:30\n测试".into())
        .await
        .unwrap();
    let received =
        eventually(|| async { contact(&bravo, &alpha.id).filter(|contact| contact.unread == 1) })
            .await;
    assert_eq!(received.device_name, "Alpha");
    assert_eq!(received.addresses, [alpha_address]);
    assert_eq!(received.last.unwrap().text, "Hover test at 10:30 测试");
    eventually(|| async {
        let history = alpha.history(&bravo_id).await.unwrap();
        (messages(&history)[0].2 == Delivery::Delivered).then_some(())
    })
    .await;

    // Bravo answers through the address learned from Alpha's message.
    bravo.send_message(&alpha.id, "Copy".into()).await.unwrap();
    eventually(|| async { contact(&alpha, &bravo_id).filter(|contact| contact.unread == 1) }).await;
    eventually(|| async {
        let history = bravo.history(&alpha.id).await.unwrap();
        (messages(&history).last()?.2 == Delivery::Delivered).then_some(())
    })
    .await;

    let bravo_id = bravo.id.clone();
    bravo.shutdown();
    let restarted = TransferService::new(
        bravo_id,
        "Bravo".into(),
        None,
        Some(first_folders(bravo_records.path())),
    );
    restarted.load_records().await;
    let restored = contact(&restarted, &alpha.id).unwrap();
    assert!(restored.saved && !restored.online);
    assert_eq!(restored.unread, 1);
    assert_eq!(restored.last.unwrap().text, "Copy");
    assert_eq!(
        messages(&restarted.history(&alpha.id).await.unwrap()),
        [
            (
                Direction::Incoming,
                "Hover test at 10:30\n测试".into(),
                Delivery::Received
            ),
            (Direction::Outgoing, "Copy".into(), Delivery::Delivered),
        ]
    );
    restarted.mark_read(&alpha.id);
    assert_eq!(contact(&restarted, &alpha.id).unwrap().unread, 0);
    alpha.shutdown();
    restarted.shutdown();
}

#[tokio::test]
async fn automatic_reception_saves_into_the_contact_folder_and_records_both_ends() {
    let alpha_records = tempfile::tempdir().unwrap();
    // Bravo runs as another process on its computer: its own records, the shared received folder.
    let bravo_lan = tempfile::tempdir().unwrap();
    let bravo_records = bravo_lan.path().join("instances").join("2");
    let (alpha, _) = started("Alpha", alpha_records.path()).await;
    let (bravo, bravo_address) = start(folders_service(
        "Bravo",
        Folders::new(bravo_lan.path().into(), bravo_records.clone()),
    ))
    .await;
    let bravo_id = alpha.add_address(bravo_address).await.unwrap();
    alpha
        .send_message(&bravo_id, "Sending the log".into())
        .await
        .unwrap();
    eventually(|| async { contact(&bravo, &alpha.id) }).await;
    bravo.set_alias(&alpha.id, "Field: Laptop").unwrap();
    bravo.set_auto_receive(&alpha.id, true).unwrap();

    let source = tempfile::tempdir().unwrap();
    let file = source.path().join("flight.ulg");
    fs::write(&file, b"ULog payload").unwrap();
    let logs = source.path().join("logs");
    fs::create_dir(&logs).unwrap();
    fs::write(logs.join("a.txt"), b"first").unwrap();
    alpha
        .send_files(&bravo_id, vec![file.clone(), logs.clone()])
        .await
        .unwrap();

    let completed = |service: Arc<TransferService>, contact: String, count: usize| async move {
        eventually(|| async {
            let history = service.history(&contact).await.unwrap();
            let done = history
                .0
                .iter()
                .filter_map(|entry| match entry {
                    ChatEntry::Transfer {
                        direction,
                        phase: Some(Phase::Complete),
                        destination,
                        ..
                    } => Some((*direction, destination.clone())),
                    _ => None,
                })
                .collect::<Vec<_>>();
            (done.len() == count).then_some(done)
        })
        .await
    };
    let received = completed(bravo.clone(), alpha.id.clone(), 1).await;
    assert_eq!(received[0].0, Direction::Incoming);
    // Files land directly in the contact's folder, without a folder per transfer.
    let folder = bravo_lan
        .path()
        .join(RECEIVED_DIR)
        .join("Field_ Laptop")
        .canonicalize()
        .unwrap();
    assert_eq!(received[0].1.as_deref(), Some(folder.as_path()));
    assert!(bravo_records.join(CONTACTS_FILE).is_file());
    assert!(bravo_records.join(HISTORY_DIR).is_dir());
    assert!(!bravo_records.join(RECEIVED_DIR).exists());
    assert!(!bravo_lan.path().join(CONTACTS_FILE).exists());
    assert_eq!(
        bravo.status().records_dir.as_deref(),
        Some(bravo_lan.path())
    );
    assert_eq!(
        fs::read(folder.join("flight.ulg")).unwrap(),
        b"ULog payload"
    );
    assert_eq!(fs::read(folder.join("logs/a.txt")).unwrap(), b"first");
    assert_eq!(contact(&bravo, &alpha.id).unwrap().unread, 2);

    let sent = completed(alpha.clone(), bravo_id.clone(), 1).await;
    assert_eq!(sent[0].0, Direction::Outgoing);
    let outgoing = alpha.status().transfers[0].id.clone();
    assert_eq!(
        alpha.recorded_location(&bravo_id, &outgoing).await.unwrap(),
        (Direction::Outgoing, Some(file.canonicalize().unwrap()))
    );

    // The same names again are numbered instead of overwriting the earlier files.
    fs::write(&file, b"Second payload").unwrap();
    fs::write(logs.join("a.txt"), b"second").unwrap();
    alpha
        .send_files(&bravo_id, vec![file.clone(), logs.clone()])
        .await
        .unwrap();
    completed(bravo.clone(), alpha.id.clone(), 2).await;
    assert_eq!(
        fs::read(folder.join("flight.ulg")).unwrap(),
        b"ULog payload"
    );
    assert_eq!(
        fs::read(folder.join("flight (2).ulg")).unwrap(),
        b"Second payload"
    );
    assert_eq!(fs::read(folder.join("logs/a.txt")).unwrap(), b"first");
    assert_eq!(fs::read(folder.join("logs (2)/a.txt")).unwrap(), b"second");
    // The recorded locations follow the numbered names, so a received log opens the right file.
    let saved = bravo
        .history(&alpha.id)
        .await
        .unwrap()
        .0
        .into_iter()
        .filter_map(|entry| match entry {
            ChatEntry::Transfer {
                direction: Direction::Incoming,
                saved,
                ..
            } => Some(saved),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(
        saved,
        [
            vec![folder.join("flight.ulg"), folder.join("logs")],
            vec![folder.join("flight (2).ulg"), folder.join("logs (2)")],
        ]
    );
    let mut names = fs::read_dir(&folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect::<Vec<_>>();
    names.sort();
    assert_eq!(names, ["flight (2).ulg", "flight.ulg", "logs", "logs (2)"]);
    alpha.shutdown();
    bravo.shutdown();
}

#[tokio::test]
async fn older_senders_and_invalid_messages_are_filed_safely() {
    let records = tempfile::tempdir().unwrap();
    let (receiver, address) = started("Receiver", records.path()).await;
    let post = |path: &str, body: serde_json::Value| {
        request(address, Method::POST, path)
            .body(bytes_body(body.to_string()))
            .unwrap()
    };

    let offer = Offer {
        id: random_id().unwrap(),
        sender: "Old GCS".into(),
        entries: vec![Entry::File {
            path: "a.txt".into(),
            size: 4,
        }],
        sender_id: None,
        reply_port: None,
    };
    let reply = short_call(
        address,
        post("/v1/offers", serde_json::to_value(&offer).unwrap()),
    )
    .await
    .unwrap();
    assert_eq!(reply.code, StatusCode::ACCEPTED);
    let legacy = contact(&receiver, "ip-127-0-0-1").unwrap();
    assert_eq!(legacy.name, "Old GCS");
    assert!(!legacy.chat);
    assert_eq!(
        transfer(&receiver.history("ip-127-0-0-1").await.unwrap()),
        Some((Direction::Incoming, None, None))
    );
    assert_eq!(
        receiver
            .send_message("ip-127-0-0-1", "hello".into())
            .await
            .unwrap_err(),
        FILES_ONLY
    );

    let sender = random_id().unwrap();
    let wire = |id: &str, sender: &str, text: &str| serde_json::json!({ "id": id, "senderId": sender, "sender": "Remote", "text": text });
    let rejected = [
        wire(&random_id().unwrap(), "../../etc", "hello"),
        wire(&random_id().unwrap(), &sender, "   "),
        wire(&random_id().unwrap(), &receiver.id, "from myself"),
    ];
    for body in rejected {
        let reply = short_call(address, post("/v1/messages", body))
            .await
            .unwrap();
        assert_eq!(reply.code, StatusCode::BAD_REQUEST);
    }
    let id = random_id().unwrap();
    for _ in 0..2 {
        let reply = short_call(address, post("/v1/messages", wire(&id, &sender, "once")))
            .await
            .unwrap();
        assert_eq!(reply.code, StatusCode::ACCEPTED);
    }
    assert_eq!(
        messages(&receiver.history(&sender).await.unwrap()),
        [(Direction::Incoming, "once".into(), Delivery::Received)]
    );
    assert!(receiver.history("../contacts").await.is_err());
    receiver.shutdown();
}

#[tokio::test]
async fn unreadable_contacts_are_left_untouched_and_history_stays_in_memory() {
    let records = tempfile::tempdir().unwrap();
    let contacts = records.path().join(CONTACTS_FILE);
    fs::write(&contacts, b"{ not json").unwrap();
    let (receiver, address) = started("Receiver", records.path()).await;
    assert!(receiver
        .status()
        .records_error
        .unwrap()
        .contains("contacts.json"));

    let sender = random_id().unwrap();
    let body = serde_json::json!({
        "id": random_id().unwrap(), "senderId": sender, "sender": "Remote", "text": "kept",
    });
    let reply = short_call(
        address,
        request(address, Method::POST, "/v1/messages")
            .body(bytes_body(body.to_string()))
            .unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(reply.code, StatusCode::ACCEPTED);
    assert_eq!(
        messages(&receiver.history(&sender).await.unwrap()),
        [(Direction::Incoming, "kept".into(), Delivery::Received)]
    );
    assert_eq!(fs::read(&contacts).unwrap(), b"{ not json");
    assert!(!history_path(records.path(), &sender).exists());
    receiver.shutdown();
}
