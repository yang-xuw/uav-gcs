use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc, Arc, Mutex,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use mavlink::dialects::ardupilotmega::{self as dialect, MavMessage};
use mavlink::error::MessageReadError;
use mavlink::{Connection, MavConnection, MavHeader, Message};
use tauri::{AppHandle, Emitter};

use crate::telemetry::{ConnStatus, MavlinkFieldFrame, MavlinkMessageEvent, TelemetryData};

const INSPECTOR_BATCH_INTERVAL: Duration = Duration::from_millis(16);
const INSPECTOR_MAX_BATCH_SIZE: usize = 512;
const INSPECTOR_MAX_PAYLOAD_LEN: usize = 2048;

pub enum ServiceCommand {
    ArmDisarm(bool),
    Rtl,
    SetMode(String),
    Disconnect,
}

pub struct MavLinkState {
    command_tx: Mutex<Option<mpsc::Sender<ServiceCommand>>>,
    telemetry: Arc<Mutex<TelemetryData>>,
    running: Arc<AtomicBool>,
    bytes_received: Arc<Mutex<u64>>,
    conn_type: Arc<Mutex<String>>,
    inspector_active: Arc<AtomicBool>,
    plot_active: Arc<AtomicBool>,
}

impl MavLinkState {
    pub fn new() -> Self {
        Self {
            command_tx: Mutex::new(None),
            telemetry: Arc::new(Mutex::new(TelemetryData::default())),
            running: Arc::new(AtomicBool::new(false)),
            bytes_received: Arc::new(Mutex::new(0)),
            conn_type: Arc::new(Mutex::new(String::new())),
            inspector_active: Arc::new(AtomicBool::new(false)),
            plot_active: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn connect(&self, app_handle: AppHandle, address: String) -> Result<(), String> {
        if self.running.load(Ordering::SeqCst) {
            return Err("Already connected".into());
        }

        let conn_type = if address.starts_with("serial:") {
            "SERIAL"
        } else if address.starts_with("tcp") {
            "NETWORK"
        } else {
            "NETWORK"
        }
        .to_string();

        *self.conn_type.lock().unwrap() = conn_type.clone();

        let _ = app_handle.emit(
            "conn-status",
            ConnStatus {
                status: "CONNECTING".into(),
                conn_type: conn_type.clone(),
            },
        );
        let _ = app_handle.emit("log-msg", format!("Connecting to {}...", address));
        if let Some((port, baud)) = parse_serial_address(&address) {
            let _ = app_handle.emit(
                "log-msg",
                format!("Serial settings: port={} baud={}", port, baud),
            );
        }

        let running = self.running.clone();
        let telemetry = self.telemetry.clone();
        let bytes_received = self.bytes_received.clone();
        let inspector_active = self.inspector_active.clone();
        let plot_active = self.plot_active.clone();
        let (tx, rx) = mpsc::channel::<ServiceCommand>();

        *self.command_tx.lock().unwrap() = Some(tx);

        std::thread::spawn(move || match mavlink::connect::<MavMessage>(&address) {
            Ok(mut conn) => {
                conn.set_allow_recv_any_version(true);
                let _ = app_handle.emit(
                    "conn-status",
                    ConnStatus {
                        status: "CONNECTED".into(),
                        conn_type: conn_type.clone(),
                    },
                );
                let _ = app_handle.emit(
                    "log-msg",
                    format!("Connected ({}). Waiting for telemetry...", conn_type),
                );
                let _ = app_handle.emit(
                    "log-msg",
                    "MAVLink RX accepts both v1 and v2 frames".to_string(),
                );

                running.store(true, Ordering::SeqCst);
                Self::run_recv_loop(
                    conn,
                    &app_handle,
                    &running,
                    &telemetry,
                    &bytes_received,
                    &conn_type,
                    rx,
                    &inspector_active,
                    &plot_active,
                );
            }
            Err(e) => {
                let _ = app_handle.emit(
                    "conn-status",
                    ConnStatus {
                        status: "DISCONNECTED".into(),
                        conn_type: "NONE".into(),
                    },
                );
                let msg = format!("Connection failed: {}", e);
                let _ = app_handle.emit("log-msg", msg);
            }
        });

        Ok(())
    }

    fn run_recv_loop(
        conn: Connection<MavMessage>,
        app_handle: &AppHandle,
        running: &AtomicBool,
        telemetry: &Arc<Mutex<TelemetryData>>,
        bytes_received: &Arc<Mutex<u64>>,
        _conn_type: &str,
        cmd_rx: mpsc::Receiver<ServiceCommand>,
        inspector_active: &AtomicBool,
        plot_active: &AtomicBool,
    ) {
        let mut telemetry_local = TelemetryData::default();
        let mut msg_count: u64 = 0;
        let mut last_data_at = Instant::now();
        let mut last_emit_at = Instant::now();
        let mut no_data_logged = false;
        let mut telemetry_dirty = false;
        let mut bytes_dirty = false;
        let mut latest_bytes = 0;
        let mut read_error_count: u64 = 0;
        let mut inspector_batch: Vec<MavlinkMessageEvent> = Vec::new();
        let mut last_inspector_emit_at = Instant::now();
        let mut plot_field_batch: Vec<MavlinkFieldFrame> = Vec::new();
        let mut last_rx_debug_at = Instant::now()
            .checked_sub(Duration::from_secs(1))
            .unwrap_or_else(Instant::now);
        let mut last_error_debug_at = Instant::now()
            .checked_sub(Duration::from_secs(1))
            .unwrap_or_else(Instant::now);

        while running.load(Ordering::SeqCst) {
            let mut received_any = false;

            let inspector_available = inspector_active.load(Ordering::SeqCst);
            let plot_available = plot_active.load(Ordering::SeqCst);

            // Process commands first so high-rate telemetry cannot delay user actions.
            while let Ok(cmd) = cmd_rx.try_recv() {
                match cmd {
                    ServiceCommand::ArmDisarm(arm) => {
                        let param = if arm { 1.0 } else { 0.0 };
                        if let Err(e) = send_command_long(
                            &conn,
                            dialect::MavCmd::MAV_CMD_COMPONENT_ARM_DISARM,
                            param,
                        ) {
                            log::error!("Send arm/disarm failed: {:?}", e);
                        }
                    }
                    ServiceCommand::Rtl => {
                        if let Err(e) = send_command_long(
                            &conn,
                            dialect::MavCmd::MAV_CMD_NAV_RETURN_TO_LAUNCH,
                            0.0,
                        ) {
                            log::error!("Send RTL failed: {:?}", e);
                        }
                    }
                    ServiceCommand::SetMode(mode) => {
                        // Mode change via COMMAND_LONG
                        if let Err(e) = send_set_mode(&conn, &mode) {
                            log::error!("Send set mode failed: {:?}", e);
                        }
                    }
                    ServiceCommand::Disconnect => {
                        running.store(false, Ordering::SeqCst);
                    }
                }
            }

            // Drain more than one frame per loop. Reading only one frame then sleeping
            // causes visible telemetry to lag behind when the MAVLink stream is busy.
            for _ in 0..256 {
                match conn.try_recv() {
                    Ok((header, msg)) => {
                        if msg_count == 0 {
                            let _ =
                                app_handle.emit("log-msg", "Receiving telemetry...".to_string());
                        }

                        received_any = true;
                        no_data_logged = false;
                        last_data_at = Instant::now();
                        msg_count += 1;
                        read_error_count = 0;

                        let mut bc = bytes_received.lock().unwrap();
                        *bc += 30;
                        latest_bytes = *bc;
                        bytes_dirty = true;
                        drop(bc);

                        telemetry_dirty |= parse_message(&msg, &mut telemetry_local);

                        if inspector_available {
                            let payload = format_payload(&msg);
                            inspector_batch.push(MavlinkMessageEvent {
                                sequence: msg_count,
                                timestamp_ms: now_millis(),
                                name: msg.message_name().to_string(),
                                message_id: msg.message_id(),
                                system_id: header.system_id,
                                component_id: header.component_id,
                                packet_sequence: header.sequence,
                                payload,
                            });

                            if inspector_batch.len() >= INSPECTOR_MAX_BATCH_SIZE {
                                flush_inspector_batch(
                                    app_handle,
                                    &mut inspector_batch,
                                    &mut last_inspector_emit_at,
                                );
                            }
                        }

                        if plot_available {
                            if let Some(frame) = extract_fields(&msg) {
                                plot_field_batch.push(frame);
                            }
                        }

                        if last_rx_debug_at.elapsed() >= Duration::from_secs(1) {
                            let _ = app_handle.emit(
                                "log-msg",
                                format!(
                                    "RX MAVLink: #{} {} id={} sys={} comp={} seq={}",
                                    msg_count,
                                    msg.message_name(),
                                    msg.message_id(),
                                    header.system_id,
                                    header.component_id,
                                    header.sequence
                                ),
                            );
                            last_rx_debug_at = Instant::now();
                        }
                    }
                    Err(e) => match e {
                        MessageReadError::Parse(_) => {
                            read_error_count += 1;
                            if last_error_debug_at.elapsed() >= Duration::from_secs(1) {
                                let _ = app_handle.emit(
                                    "log-msg",
                                    format!("RX parse error x{}: {}", read_error_count, e),
                                );
                                last_error_debug_at = Instant::now();
                            }
                            continue;
                        }
                        MessageReadError::Io(e) => {
                            if should_log_io_error(&e) {
                                read_error_count += 1;
                                if last_error_debug_at.elapsed() >= Duration::from_secs(1) {
                                    let _ = app_handle.emit(
                                        "log-msg",
                                        format!("RX IO error x{}: {}", read_error_count, e),
                                    );
                                    last_error_debug_at = Instant::now();
                                }
                            }
                            break;
                        }
                    },
                }
            }

            let now = Instant::now();
            if now.duration_since(last_inspector_emit_at) >= INSPECTOR_BATCH_INTERVAL {
                flush_inspector_batch(
                    app_handle,
                    &mut inspector_batch,
                    &mut last_inspector_emit_at,
                );
            }

            if now.duration_since(last_emit_at) >= Duration::from_millis(33) {
                if telemetry_dirty {
                    *telemetry.lock().unwrap() = telemetry_local.clone();
                    let _ = app_handle.emit("telemetry", &telemetry_local);
                    telemetry_dirty = false;
                }

                if bytes_dirty {
                    let _ = app_handle.emit("bytes-received", latest_bytes);
                    bytes_dirty = false;
                }

                if !plot_field_batch.is_empty() {
                    let _ = app_handle.emit("mavlink-fields", plot_field_batch.as_slice());
                    plot_field_batch.clear();
                }

                last_emit_at = now;
            }

            if !no_data_logged && now.duration_since(last_data_at) >= Duration::from_secs(5) {
                let _ = app_handle.emit(
                    "log-msg",
                    "No MAVLink data received for 5 seconds".to_string(),
                );
                no_data_logged = true;
            }

            if received_any {
                std::thread::sleep(Duration::from_millis(1));
            } else {
                std::thread::sleep(Duration::from_millis(5));
            }
        }

        flush_inspector_batch(
            app_handle,
            &mut inspector_batch,
            &mut last_inspector_emit_at,
        );

        // Disconnected
        let _ = app_handle.emit("log-msg", "Disconnected".to_string());
        let _ = app_handle.emit(
            "conn-status",
            ConnStatus {
                status: "DISCONNECTED".into(),
                conn_type: "NONE".into(),
            },
        );
    }

    pub fn send_command(&self, command: ServiceCommand) -> Result<(), String> {
        match self.command_tx.lock().unwrap().as_ref() {
            Some(tx) => tx.send(command).map_err(|e| format!("Send failed: {}", e)),
            None => Err("Not connected".into()),
        }
    }

    pub fn set_inspector_active(&self, active: bool) {
        self.inspector_active.store(active, Ordering::SeqCst);
    }

    pub fn set_plot_active(&self, active: bool) {
        self.plot_active.store(active, Ordering::SeqCst);
    }

    pub fn is_inspector_active(&self) -> bool {
        self.inspector_active.load(Ordering::SeqCst)
    }

    pub fn disconnect(&self) {
        self.running.store(false, Ordering::SeqCst);
        // Send disconnect to unblock any pending operations
        if let Some(tx) = self.command_tx.lock().unwrap().as_ref() {
            let _ = tx.send(ServiceCommand::Disconnect);
        }
        *self.command_tx.lock().unwrap() = None;
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }
}

fn parse_serial_address(address: &str) -> Option<(&str, &str)> {
    let settings = address.strip_prefix("serial:")?;
    settings.rsplit_once(':')
}

fn should_log_io_error(error: &std::io::Error) -> bool {
    !matches!(
        error.kind(),
        std::io::ErrorKind::WouldBlock
            | std::io::ErrorKind::TimedOut
            | std::io::ErrorKind::UnexpectedEof
    )
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn format_payload(msg: &MavMessage) -> String {
    let mut payload = format!("{:#?}", msg);
    if payload.len() > INSPECTOR_MAX_PAYLOAD_LEN {
        let mut truncate_at = INSPECTOR_MAX_PAYLOAD_LEN;
        while truncate_at > 0 && !payload.is_char_boundary(truncate_at) {
            truncate_at -= 1;
        }
        payload.truncate(truncate_at);
        payload.push_str("...");
    }
    payload
}

fn flush_inspector_batch(
    app_handle: &AppHandle,
    batch: &mut Vec<MavlinkMessageEvent>,
    last_emit_at: &mut Instant,
) {
    if batch.is_empty() {
        *last_emit_at = Instant::now();
        return;
    }

    let _ = app_handle.emit("mavlink-messages", batch.as_slice());
    batch.clear();
    *last_emit_at = Instant::now();
}

fn extract_fields(msg: &MavMessage) -> Option<MavlinkFieldFrame> {
    let value = serde_json::to_value(msg).ok()?;
    let obj = value.as_object()?;

    let mut values = Vec::new();
    for (key, val) in obj {
        match val {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    values.push((key.clone(), f));
                }
            }
            serde_json::Value::Array(arr) => {
                // Flatten arrays like [f32; N] into indexed fields
                for (i, v) in arr.iter().enumerate() {
                    if let Some(f) = v.as_f64() {
                        values.push((format!("{}_{}", key, i), f));
                    }
                }
            }
            _ => {}
        }
    }

    if values.is_empty() {
        return None;
    }

    Some(MavlinkFieldFrame {
        name: msg.message_name().to_string(),
        timestamp_ms: now_millis(),
        values,
    })
}

fn parse_message(msg: &MavMessage, t: &mut TelemetryData) -> bool {
    match msg {
        MavMessage::ATTITUDE(data) => {
            t.roll = (data.roll as f64).to_degrees();
            t.pitch = (data.pitch as f64).to_degrees();
            t.yaw = (data.yaw as f64).to_degrees();
            true
        }
        MavMessage::GLOBAL_POSITION_INT(data) => {
            t.alt = data.relative_alt as f64 / 1000.0;
            true
        }
        MavMessage::SYS_STATUS(data) => {
            if data.battery_remaining >= 0 {
                t.battery = data.battery_remaining as i32;
                true
            } else {
                false
            }
        }
        MavMessage::GPS_RAW_INT(data) => {
            t.gps_count = data.satellites_visible;
            true
        }
        MavMessage::HEARTBEAT(data) => {
            use mavlink::dialects::ardupilotmega::MavModeFlag;
            t.is_armed = data
                .base_mode
                .contains(MavModeFlag::MAV_MODE_FLAG_SAFETY_ARMED);
            t.flight_mode = format!("{:?}", data.custom_mode);
            true
        }
        _ => false,
    }
}

fn send_command_long(
    conn: &dyn MavConnection<MavMessage>,
    command: dialect::MavCmd,
    param1: f32,
) -> Result<(), String> {
    let msg = MavMessage::COMMAND_LONG(dialect::COMMAND_LONG_DATA {
        target_system: 1,
        target_component: 1,
        command,
        confirmation: 0,
        param1,
        param2: 0.0,
        param3: 0.0,
        param4: 0.0,
        param5: 0.0,
        param6: 0.0,
        param7: 0.0,
    });

    conn.send(&MavHeader::default(), &msg)
        .map(|_| ())
        .map_err(|e| format!("{:?}", e))
}

fn send_set_mode(conn: &dyn MavConnection<MavMessage>, _mode: &str) -> Result<(), String> {
    send_command_long(conn, dialect::MavCmd::MAV_CMD_DO_SET_MODE, 1.0)
}
