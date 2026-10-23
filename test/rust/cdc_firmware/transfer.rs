use super::*;
use crate::cdc_firmware::package::u32_at;
use crate::cdc_firmware::test_support::{client, device, info_payload, package, reply};
use crate::cdc_firmware::wire::{encode, GET_INFO};
use std::sync::Arc;

#[test]
fn uploads_the_exact_package_body_with_padding_and_unaligned_tail_then_commits() {
    let body: Vec<u8> = (0..1029)
        .map(|index| if index < 32 { 0 } else { index as u8 })
        .collect();
    let package = package(&body);
    let expected_header = package.header;
    let (mut client, writes, _) = client(move |request, _| {
        let (state, next) = match request[5] {
            BEGIN => {
                assert_eq!(&request[24..], expected_header);
                (2, 0)
            }
            DATA => (4, u32_at(request, 24) + request.len() as u32 - 28),
            END | REBOOT => (6, 1029),
            _ => panic!("unexpected command"),
        };
        Ok(reply(request, 19, 0, state, next))
    });
    let mut stages = Vec::new();
    let outcome = upload(
        &mut client,
        &device(&package),
        &package,
        &AtomicBool::new(false),
        &mut |event| match event {
            Event::Progress { stage, offset, .. } => stages.push((stage, offset)),
            Event::Committed => stages.push(("committed", 1029)),
            _ => {}
        },
    )
    .unwrap();
    assert!(matches!(
        outcome,
        Outcome::Committed {
            reboot_confirmed: true,
            ..
        }
    ));
    let writes = writes.borrow();
    assert_eq!(
        writes.iter().map(|frame| frame[5]).collect::<Vec<_>>(),
        [BEGIN, DATA, DATA, END, REBOOT]
    );
    assert_eq!(
        writes
            .iter()
            .filter(|frame| frame[5] == DATA)
            .flat_map(|frame| frame[28..].to_vec())
            .collect::<Vec<_>>(),
        body
    );
    assert!(writes[2].len() == 24 + 4 + 5);
    assert!(
        stages
            .iter()
            .position(|&(stage, offset)| stage == "transferring" && offset == 1029)
            .unwrap()
            < stages
                .iter()
                .position(|&(stage, _)| stage == "committed")
                .unwrap()
    );
}

#[test]
fn uses_only_the_id_and_resume_offset_returned_by_begin() {
    let package = package(&[7; 1031]);
    let (mut client, writes, _) = client(|request, _| {
        if request[5] == BEGIN {
            return Ok(reply(request, 88, 0, 2, 1024));
        }
        assert_eq!(u32_at(request, 12), 88);
        if request[5] == DATA {
            assert_eq!(u32_at(request, 24), 1024);
        }
        Ok(reply(
            request,
            88,
            0,
            if request[5] == DATA { 3 } else { 6 },
            1031,
        ))
    });
    upload(
        &mut client,
        &device(&package),
        &package,
        &AtomicBool::new(false),
        &mut |_| {},
    )
    .unwrap();
    assert_eq!(
        writes
            .borrow()
            .iter()
            .filter(|frame| frame[5] == DATA)
            .count(),
        1
    );
}

#[test]
fn rejects_target_mismatch_and_invalid_begin_before_any_data_is_sent() {
    let package = package(b"abc");
    let (mut client, writes, _) = client(|request, _| Ok(reply(request, 0, 0, 2, 0)));
    let mut wrong = device(&package);
    wrong.target_id = 1;
    assert!(upload(
        &mut client,
        &wrong,
        &package,
        &AtomicBool::new(false),
        &mut |_| {}
    )
    .is_err());
    assert!(writes.borrow().is_empty());
    assert!(upload(
        &mut client,
        &device(&package),
        &package,
        &AtomicBool::new(false),
        &mut |_| {}
    )
    .is_err());
    assert_eq!(writes.borrow().len(), 1);
}

#[test]
fn rejects_false_success_offsets_and_limits_explicit_offset_corrections() {
    for (status, next, count) in [(0, 1, 1), (10, 0, 4), (10, 50, 1)] {
        let package = package(b"abc");
        let (mut client, writes, _) = client(move |request, _| {
            Ok(reply(
                request,
                8,
                if request[5] == BEGIN { 0 } else { status },
                2,
                if request[5] == BEGIN { 0 } else { next },
            ))
        });
        assert!(upload(
            &mut client,
            &device(&package),
            &package,
            &AtomicBool::new(false),
            &mut |_| {}
        )
        .is_err());
        assert_eq!(
            writes
                .borrow()
                .iter()
                .filter(|request| request[5] == DATA)
                .count(),
            count
        );
        assert!(writes
            .borrow()
            .iter()
            .all(|request| request[5] != END && request[5] != REBOOT));
    }
}

#[test]
fn end_must_confirm_both_success_state_and_complete_size() {
    for (status, state, next) in [(0, 5, 3), (0, 6, 2), (9, 7, 3)] {
        let package = package(b"abc");
        let (mut client, writes, _) = client(move |request, _| {
            Ok(match request[5] {
                BEGIN => reply(request, 9, 0, 2, 0),
                DATA => reply(request, 9, 0, 2, 3),
                END => reply(request, 9, status, state, next),
                _ => panic!("must not reboot"),
            })
        });
        assert!(upload(
            &mut client,
            &device(&package),
            &package,
            &AtomicBool::new(false),
            &mut |_| {}
        )
        .is_err());
        assert_eq!(writes.borrow().len(), 3);
    }
}

#[test]
fn lost_end_reply_uses_the_full_package_identity_to_confirm_commit() {
    for correct_hash in [true, false] {
        let package = package(b"abc");
        let mut info = info_payload(&package, 9, 6, 3);
        if !correct_hash {
            info[64] ^= 1;
        }
        let (mut client, writes, _) = client(move |request, _| {
            Ok(match request[5] {
                BEGIN => reply(request, 9, 0, 2, 0),
                DATA => reply(request, 9, 0, 2, 3),
                END => vec![],
                GET_INFO => encode(0x81, u32_at(request, 8), 9, &info).unwrap(),
                REBOOT => reply(request, 9, 0, 6, 3),
                _ => panic!("unexpected command"),
            })
        });
        let result = upload(
            &mut client,
            &device(&package),
            &package,
            &AtomicBool::new(false),
            &mut |_| {},
        );
        assert_eq!(result.is_ok(), correct_hash);
        assert_eq!(
            writes
                .borrow()
                .iter()
                .filter(|request| request[5] == END)
                .count(),
            3
        );
        assert_eq!(
            writes.borrow().iter().any(|request| request[5] == REBOOT),
            correct_hash
        );
    }
}

#[test]
fn lost_reboot_reply_preserves_verified_commit_and_does_not_restart_transfer() {
    let package = package(b"abc");
    let (mut client, writes, _) = client(|request, _| {
        Ok(match request[5] {
            BEGIN => reply(request, 9, 0, 2, 0),
            DATA => reply(request, 9, 0, 2, 3),
            END => reply(request, 9, 0, 6, 3),
            REBOOT => vec![],
            _ => panic!("unexpected command"),
        })
    });
    assert!(matches!(
        upload(
            &mut client,
            &device(&package),
            &package,
            &AtomicBool::new(false),
            &mut |_| {}
        )
        .unwrap(),
        Outcome::Committed {
            reboot_confirmed: false,
            ..
        }
    ));
    assert_eq!(
        writes
            .borrow()
            .iter()
            .filter(|request| request[5] == BEGIN)
            .count(),
        1
    );
    assert_eq!(
        writes
            .borrow()
            .iter()
            .filter(|request| request[5] == REBOOT)
            .count(),
        3
    );
}

#[test]
fn cancellation_waits_for_the_data_reply_then_aborts_the_confirmed_id() {
    let package = package(&[1; 2000]);
    let cancel = Arc::new(AtomicBool::new(false));
    let flag = cancel.clone();
    let info = info_payload(&package, 9, 0, 0);
    let (mut client, writes, _) = client(move |request, _| {
        Ok(match request[5] {
            BEGIN => reply(request, 9, 0, 2, 0),
            DATA => {
                flag.store(true, Ordering::SeqCst);
                reply(request, 9, 0, 4, 1024)
            }
            ABORT => {
                assert_eq!(u32_at(request, 12), 9);
                reply(request, 9, 0, 0, 0)
            }
            GET_INFO => encode(0x81, u32_at(request, 8), 9, &info).unwrap(),
            _ => panic!("must not commit or reboot"),
        })
    });
    assert!(matches!(
        upload(
            &mut client,
            &device(&package),
            &package,
            &cancel,
            &mut |_| {}
        )
        .unwrap(),
        Outcome::Cancelled {
            confirmed: true,
            ..
        }
    ));
    assert_eq!(
        writes
            .borrow()
            .iter()
            .map(|request| request[5])
            .collect::<Vec<_>>(),
        [BEGIN, DATA, ABORT, GET_INFO]
    );
}

#[test]
fn cancellation_after_end_success_never_aborts_committed_firmware() {
    let package = package(b"abc");
    let cancel = Arc::new(AtomicBool::new(false));
    let flag = cancel.clone();
    let (mut client, writes, _) = client(move |request, _| {
        Ok(match request[5] {
            BEGIN => reply(request, 9, 0, 2, 0),
            DATA => reply(request, 9, 0, 2, 3),
            END => {
                flag.store(true, Ordering::SeqCst);
                reply(request, 9, 0, 6, 3)
            }
            _ => panic!("must not abort or reboot"),
        })
    });
    assert!(matches!(
        upload(
            &mut client,
            &device(&package),
            &package,
            &cancel,
            &mut |_| {}
        )
        .unwrap(),
        Outcome::Committed {
            reboot_confirmed: false,
            ..
        }
    ));
    assert_eq!(writes.borrow().len(), 3);
}
