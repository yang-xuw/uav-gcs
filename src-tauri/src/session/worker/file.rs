use super::*;

impl SessionWorker {
    pub(in crate::session) fn run_file_session(
        session_id: String,
        events: SessionEmitter,
        mut transport: Box<dyn crate::transport::Transport>,
        mut parser: Box<dyn ProtocolAdapter>,
        cmd_rx: mpsc::Receiver<WorkerCommand>,
    ) {
        let sid = session_id;
        let loaded = crate::session::file_source::read_file_source(
            transport.as_mut(),
            parser.as_mut(),
            || events.flow.stopped() || file_load_cancelled(&cmd_rx),
            |output| {
                publish_protocol_output(&events, &sid, None, output);
            },
            |bytes| events.flow.observe_parser_bytes(bytes),
        );
        if events.flow.stopped() {
            parser.on_disconnect();
            if let Some(error) = events.flow.failure() {
                emit_session_status(&events, &sid, SessionStatus::Error, Some(error));
            } else {
                emit_session_status(&events, &sid, SessionStatus::Idle, None);
            }
            return;
        }
        match loaded {
            Ok(Some(completeness)) => {
                let message = match completeness {
                    crate::protocol::InputCompleteness::Complete => "complete",
                    crate::protocol::InputCompleteness::Partial => "partial",
                };
                emit_session_status(&events, &sid, SessionStatus::Ready, Some(message.into()));
            }
            Ok(None) => {
                parser.on_disconnect();
                emit_session_status(&events, &sid, SessionStatus::Idle, None);
                return;
            }
            Err(error) => {
                parser.on_disconnect();
                emit_session_status(&events, &sid, SessionStatus::Error, Some(error));
                return;
            }
        }

        // Serve indexed plot queries while the finite source remains open.
        while !events.flow.stopped() {
            // A late frontend rejection can stop delivery after Ready, with no
            // command queued. Periodically check it so the parser is released.
            let cmd = match cmd_rx.recv_timeout(std::time::Duration::from_millis(100)) {
                Ok(cmd) => cmd,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };
            if events.flow.stopped() {
                break;
            }
            match cmd {
                WorkerCommand::QueryPlotData { request, reply_tx } => {
                    let _ = reply_tx.send(parser.query_plot_data(&request));
                }
                WorkerCommand::QueryMessage { request, reply_tx } => {
                    let _ = reply_tx.send(parser.query_message(&request));
                }
                WorkerCommand::SendProtocolCommand { reply_tx, .. } => {
                    let _ = reply_tx.send(Err("File sessions do not support protocol TX".into()));
                }
                WorkerCommand::Disconnect => break,
                WorkerCommand::SendBytes(_)
                | WorkerCommand::StartRepeatSend { .. }
                | WorkerCommand::StopRepeatSend { .. } => {}
            }
        }

        parser.on_disconnect();
        if let Some(error) = events.flow.failure() {
            emit_session_status(&events, &sid, SessionStatus::Error, Some(error));
            return;
        }
        let _ = events.emit(
            "session-status",
            SessionStatusEvent {
                session_id: sid.clone(),
                status: SessionStatus::Disconnecting,
                message: None,
            },
        );
        let _ = events.emit(
            "session-status",
            SessionStatusEvent {
                session_id: sid.clone(),
                status: SessionStatus::Idle,
                message: None,
            },
        );
    }
}

fn file_load_cancelled(commands: &mpsc::Receiver<WorkerCommand>) -> bool {
    loop {
        match commands.try_recv() {
            Ok(WorkerCommand::Disconnect) | Err(mpsc::TryRecvError::Disconnected) => return true,
            Err(mpsc::TryRecvError::Empty) => return false,
            Ok(WorkerCommand::QueryPlotData { reply_tx, .. }) => {
                let _ = reply_tx.send(Err("File is still loading".into()));
            }
            Ok(WorkerCommand::QueryMessage { reply_tx, .. }) => {
                let _ = reply_tx.send(Err("File is still loading".into()));
            }
            Ok(WorkerCommand::SendProtocolCommand { reply_tx, .. }) => {
                let _ = reply_tx.send(Err("File sessions do not support protocol TX".into()));
            }
            Ok(_) => {}
        }
    }
}
