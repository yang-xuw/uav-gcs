uav-gcs is a desktop ground control station for drones. This MCP server drives the running app on this computer: live connections, log files and archives, decoded data and plots, MAVLink devices (parameters, configuration, vehicle logs, PX4 shell, Hammer actuator tests, firmware) and LAN Transfer to other uav-gcs computers. Actions take effect immediately; the desktop app does not ask its operator to confirm them.

- Start with `session_list`. Most tools take `sessionId` and `generation`. Reconnecting or reloading increases the generation and stale values are rejected, so read the current one again instead of guessing.
- When a TCP server or UDP connection has several peers, pass `peerId`; writes also take `peerConnectedAtMs` from `session_peers`.
- For MAVLink devices, call `device_list` and pass its `target` fields unchanged.
- A tool that returns a `taskId` keeps working in the background: poll `task_status`, stop it with `task_cancel`.
- File paths are absolute paths on this computer. `app_runtime` reports the app's documents folder.
- Tools are filtered by your permissions; ask for more with `client_request_permissions`.

Call `guide` for workflows, units, safety rules and limits.

## Identifiers

- `sessionId` names a live connection or an open document. `generation` changes on every connect, reload and file reopen; every tool that takes it checks it.
- Peers exist on TCP server and UDP sessions. `session_peers` lists `peerId` and `connectedAtMs`; pass the latter as `peerConnectedAtMs`, so a reconnected client with the same address is not mistaken for the old one.
- A MAVLink device target is `sessionId`, `generation`, `peerId`, `peerConnectedAtMs`, `systemId` and `componentId`, exactly as `device_list` returns it. Its `family` is `px4`, `hammer` or `generic`, which decides which device tools apply.
- Message keys come from `message_groups`, numeric channel keys from `channel_list`. Times are milliseconds unless a field says otherwise; native log records also accept source `timestampUs`.

## Tasks and results

- Long operations return `{ taskId, state: "running" }`. `task_status` reports `state` (`running`, `cancelling`, `succeeded`, `failed`, `partial`, `unconfirmed`, `cancelled`), `progress`, `result`, `error` and whether it is `cancellable`.
- `partial` means some items were applied, for example a parameter batch where one value failed to save. `unconfirmed` means the device did not acknowledge: the change may or may not have taken effect, so read the value back before retrying.
- Lists are paged with `offset` and `limit`. Pages report `nextOffset` (null on the last page). A single result is limited to 256 KB, so page or narrow time ranges instead of asking for everything.
- Each client can run 4 calls at once. A call waits at most 120 seconds; longer work is a task.

## Files

- Reading needs an existing regular file. Writing needs an existing parent folder and does not write through symbolic links.
- Default locations under the documents folder: `session/` for UGS archives, `ulg/`, `hlog/` and `hlg/` for downloaded vehicle logs, `lan/received/` for LAN Transfer.

## Logs, archives and data

1. `document_open` loads a `.ulg`, `.hlog`, `.hlg` or `.ugs` file and returns its session once loading finishes. `document_list` shows open documents, recent files and crash-recovery snapshots.
2. `message_groups` lists message types; `message_query` reads fields of the latest record, a retained history index, or a native log record by index or source time. `message_history` pages through retained live or UGS history.
3. `channel_list` and `channel_samples` read numeric samples without thinning. `message_export` writes JSON, JSON Lines or CSV.
4. HLG and UGS parameter snapshots use `log_parameters_list`, `log_parameters_query` and `log_parameters_export`.
5. `document_save` writes any session, live or file, to a UGS archive.

## Live connections

- `session_create` takes a transport: `{kind: "serial", port, baudRate}`, `{kind: "tcp-client" | "tcp-server", host, port}` or `{kind: "udp", localHost, localPort, remoteHost?, remotePort?}`, plus a `parserId` from `parser_list` (`mavlink`, `raw`, `line-csv`, `terminal`, …). `serial_port_list` lists ports.
- `session_connect` returns once the transport is open, with the new generation. Edit with `session_update` only while disconnected.
- `session_link_health` reports receive rate, MAVLink packet loss and sequence gaps, and with `includeOverview` the flight overview values.

## Plots and analysis

- `plot_chart_upsert` creates or edits a chart from channel keys; `xAxisChannelKey` plots one channel against another; `dimension: "3d"` with `plot_spatial_config` shows position and attitude.
- `plot_derived_upsert` defines calculated curves from an arithmetic `expression` over named `inputs`. `plot_statistics` computes interval statistics; `plot_analysis` controls the shared timeline, interval and playback.
- `workspace_select`, `workspace_select_panel` and `workspace_select_vehicle_panel` change what the operator sees; they are not needed to read data.

## MAVLink devices

- Parameters: `device_parameters` reads the cached list (the app downloads it after the first heartbeat); `device_parameter_refresh` reloads it; `device_parameter_set` writes one value and waits for the device's reply. Writes need a recent heartbeat from a disarmed vehicle.
- Hammer profiles: `device_parameter_export` saves values or differences from defaults; `device_parameter_import_preview` compares a profile with the device; `device_parameter_import_apply` writes the names you select and verifies the readback.
- Hammer configuration areas `actuator`, `radio` and `tuning`: read with `device_configuration`, check edits with `device_configuration_preview`, write with `device_configuration_apply`. Values use the device parameter units (radians, normalized 0–1). Tuning may be applied while armed; the others need a disarmed vehicle.
- Message rates: `device_message_streams` lists observed streams; `device_message_rate_set` takes `mode: "rate"` with `rateHz`, `"disable"` or `"default"` (the firmware's startup rate). The result says whether the device accepted it.
- Vehicle logs: `device_log_catalog` / `device_log_refresh` list them; `device_log_download` saves one to the documents folder and reports `localPath`, which `document_open` can load; `device_log_delete` removes logs permanently.

## Terminal, Console and PX4 shell

- Terminal sessions: `device_terminal_send` writes text or a key (`interrupt`, `escape`, `tab`, `enter`); `device_terminal_read` reads recent output.
- Raw and Line CSV sessions: `device_raw_transmission_send` sends Text or Hex once, `repeatCount` times, or with `repeatCount: 0` until `device_raw_transmission_stop` or `task_cancel`. `device_raw_transmission_status` gives the current `runId`.
- PX4 NSH: `device_px4_shell_run` runs one command and returns its output when the prompt comes back (at most 20 s). If the PX4 Shell panel is open on that vehicle the command runs there, visible to the operator; otherwise a temporary shell is used. For interactive or long-running commands use `device_px4_shell_send` (opens the panel) and read it with `device_px4_shell_output`. A link has one shell, so a temporary shell cannot open while another shell is active on it.

## Hammer actuator tests

- `device_actuator_test_start` needs a disarmed Hammer device with a complete actuator configuration. Motors are `{index, percent}` with percent 0–100; servos are `{index, angleDegrees}` within the servo's calibrated travel. Indices are 1-based logical outputs, not port numbers.
- Targets are resent at 20 Hz until `durationMs` passes. `device_actuator_test_update` replaces the whole target set (outputs you omit stop) and can restart the remaining time; `task_cancel` stops at once. The test also ends if the vehicle arms, its heartbeat goes stale or acknowledgements stop for a second.
- A connection runs one actuator test at a time, including the Actuator panel's own test.

## Firmware

- PX4 `.bin`: `workspace_open_firmware` with `tool: "firmware"` scans for the bootloader; `device_firmware_inspect` with `family: "px4"` reports its port and board ID; then `device_firmware_update` with `family: "px4"`, `port`, `boardId` and `path`.
- CDC `.pkg`: `device_firmware_inspect` checks the package. `device_firmware_update` with `family: "cdc"` takes a bootloader `port`, a running USB `sourcePort`, or a Hammer `target`. When tracking a running device, wait until `task_status` shows `progress.stage: "waiting"` before it is reset; the result's `portName` is the port confirmed by the bootloader handshake.
- Only one firmware task runs at a time. `device_firmware_maintenance` inspects, aborts, reboots or cancels.

## LAN Transfer

- `lan_status` shows this computer, the reception state, contacts (other uav-gcs computers) and transfers. `lan_history` reads a conversation in time order; `offset` pages back from the newest entries.
- `lan_send_message` and `lan_send_files` (absolute file or folder paths) deliver to a contact. The receiver accepts files unless it auto-receives from this computer. Incoming transfers wait for `lan_accept_transfer`, or `lan_cancel_transfer` to decline.
- `lan_contact_add` adds a computer by `ip:port` when discovery does not find it. `lan_browser_share` creates a 15-minute download link for devices without uav-gcs.

## Permissions and access management

- Scopes: `workspace`, `data`, `connection`, `device_read`, `device_maintenance`, `lan_transfer`, `access`. `client_request_permissions` with the complete list you want asks the operator; call it with `requestId` to check the outcome, then refresh `tools/list`.
- With `access`, `access_client_list`, `access_client_create`, `access_client_update` and `access_client_revoke` manage credentials and `access_request_decide` approves or denies requests. A new credential's token is returned once.
