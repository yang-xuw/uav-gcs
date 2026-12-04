use super::*;

impl SessionWorker {
    pub(super) fn start_repeat_send(
        &mut self,
        data: Vec<u8>,
        total: Option<u64>,
        interval: Duration,
        run_id: u64,
        console_target: Option<transmit::ConsoleTarget>,
    ) -> Result<(), String> {
        if self.repeat_send.is_some() {
            return Err("A repeat transmission is already running".into());
        }
        let now = Instant::now();
        self.repeat_send = Some(RepeatSendState {
            run_id,
            data,
            console_target,
            total,
            interval,
            sent: 0,
            next_due: now,
            last_progress_emit: now,
        });
        self.emit_repeat_send(RepeatSendStatus::Started, run_id, 0, total, None);
        Ok(())
    }
    pub(super) fn stop_repeat_send(&mut self, run_id: u64) {
        let Some(state) = self.repeat_send.take() else {
            return;
        };

        if state.run_id == run_id {
            self.emit_repeat_send(
                RepeatSendStatus::Stopped,
                state.run_id,
                state.sent,
                state.total,
                None,
            );
        } else {
            self.repeat_send = Some(state);
        }
    }
    pub(super) fn process_repeat_send_due(&mut self, now: Instant) {
        for _ in 0..MAX_REPEAT_SEND_CATCH_UP_PER_LOOP {
            let Some(mut state) = self.repeat_send.take() else {
                return;
            };

            if now < state.next_due {
                self.repeat_send = Some(state);
                return;
            }

            let written = match &state.console_target {
                Some(target) => self.write_console_target(target, &state.data),
                None => self.handle_tx_bytes(&state.data),
            };
            if let Err(error) = written {
                self.emit_log(LogLevel::Error, format!("TX repeat write error: {}", error));
                self.emit_repeat_send(
                    RepeatSendStatus::Error,
                    state.run_id,
                    state.sent,
                    state.total,
                    Some(error),
                );
                return;
            }

            state.sent += 1;
            state.next_due += state.interval;

            if state.total.is_some_and(|total| state.sent >= total) {
                self.emit_repeat_send(
                    RepeatSendStatus::Complete,
                    state.run_id,
                    state.sent,
                    state.total,
                    None,
                );
                return;
            }

            if state.sent == 1
                || now.duration_since(state.last_progress_emit) >= REPEAT_SEND_PROGRESS_INTERVAL
            {
                state.last_progress_emit = now;
                self.emit_repeat_send(
                    RepeatSendStatus::Progress,
                    state.run_id,
                    state.sent,
                    state.total,
                    None,
                );
            }

            self.repeat_send = Some(state);
        }
    }
    pub(super) fn sleep_until_next_activity(&self) {
        let sleep_for = self
            .repeat_send
            .as_ref()
            .map(|state| state.next_due.saturating_duration_since(Instant::now()))
            .unwrap_or(WORKER_IDLE_SLEEP)
            .min(WORKER_IDLE_SLEEP);

        if sleep_for.is_zero() {
            std::thread::yield_now();
        } else {
            std::thread::sleep(sleep_for);
        }
    }
}
