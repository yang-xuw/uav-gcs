use super::*;
use flate2::{write::GzEncoder, Compression};
use sha2::{Digest, Sha256};
use std::io::Write;

#[path = "capabilities.rs"]
mod capabilities;

#[path = "enums.rs"]
mod enums;

struct Device {
    json: Vec<u8>,
    compressed: Vec<u8>,
    values: Vec<u8>,
    count: u16,
    snapshot: Option<(u32, Vec<u8>)>,
    block_size: u8,
}

impl Device {
    fn update_metadata(&mut self, edit: impl FnOnce(&mut Value)) {
        let mut value: Value = serde_json::from_slice(&self.json).unwrap();
        edit(&mut value);
        self.json = serde_json::to_vec(&value).unwrap();
        let mut compressed = GzEncoder::new(vec![], Compression::default());
        compressed.write_all(&self.json).unwrap();
        self.compressed = compressed.finish().unwrap();
    }
    fn new(parameters: Vec<Value>, values: Vec<u8>) -> Self {
        let count = parameters.len() as u16;
        let json = serde_json::to_vec(
            &json!({ "format_version": 1, "value_size": values.len(), "parameters": parameters }),
        )
        .unwrap();
        let mut compressed = GzEncoder::new(vec![], Compression::default());
        compressed.write_all(&json).unwrap();
        Self {
            json,
            compressed: compressed.finish().unwrap(),
            values,
            count,
            snapshot: None,
            block_size: 224,
        }
    }
    fn numbers(count: u16) -> Self {
        let parameters = (0..count).map(|index| json!({ "id": 1000 + index, "name": format!("control.gain_{index}"),
            "type": 3, "count": 1, "value_size": 4, "offset": index as usize * 4, "unit": "Hz",
            "description": format!("第 {index} 个参数的说明"), "default": [0], "minimum": null, "maximum": null,
            "norm_minimum": null, "norm_maximum": null })).collect();
        Self::new(
            parameters,
            (0..count)
                .flat_map(|value| (value as u32).to_le_bytes())
                .collect(),
        )
    }
    fn info(&self, request: &Request) -> Response {
        let mut data = vec![1, 0, 1, 0];
        for size in [self.compressed.len(), self.json.len(), self.values.len()] {
            data.extend_from_slice(&(size as u32).to_le_bytes());
        }
        data.extend_from_slice(&Sha256::digest(&self.json));
        answer(request, 0, 0, 0, &data, 0, self.count)
    }
    fn reply(&mut self, request: &Request) -> Response {
        assert_eq!(
            (
                request.parameter,
                request.field as u8,
                request.mavtype as u8,
                request.length
            ),
            (0, 0, 0, 0)
        );
        assert_eq!(request.data, [0; 224]);
        let mut response = match request.operation as u8 {
            3 => self.info(request),
            4 => answer(request, 0, 0, 0, &self.compressed, 0, self.count),
            5 => {
                if self.snapshot.as_ref().map(|(id, _)| *id) != Some(request.request_id) {
                    self.snapshot = Some((request.request_id, self.values.clone()));
                }
                answer(
                    request,
                    0,
                    0,
                    0,
                    &self.snapshot.as_ref().unwrap().1,
                    0,
                    self.count,
                )
            }
            6 => {
                let (id, values) = self
                    .snapshot
                    .as_ref()
                    .expect("SNAPSHOT must precede VALUES");
                assert_eq!(
                    *id, request.request_id,
                    "Every VALUES page must retain the snapshot ID"
                );
                answer(request, 0, 0, 0, values, 0, self.count)
            }
            _ => panic!("Unexpected operation {}", request.operation as u8),
        };
        if request.operation as u8 != 3 {
            response.length = response.length.min(self.block_size);
        }
        response
    }
}

fn start(adapter: &mut MavlinkAdapter) -> Vec<Vec<u8>> {
    adapter
        .start_parameter_refresh(Some(
            &json!({ "protocol": "hammer", "systemId": 1, "componentId": 1 }),
        ))
        .unwrap()
}
fn finish(adapter: &mut MavlinkAdapter, device: &mut Device, frames: Vec<Vec<u8>>) -> Vec<Request> {
    finish_with_definitions(adapter, device, frames).0
}
fn finish_with_definitions(
    adapter: &mut MavlinkAdapter,
    device: &mut Device,
    frames: Vec<Vec<u8>>,
) -> (
    Vec<Request>,
    Vec<crate::session::types::MavlinkParameterDefinitionsEvent>,
) {
    let mut pending: VecDeque<_> = frames.into();
    let mut requests = vec![];
    let mut definitions = vec![];
    while let Some(frame) = pending.pop_front() {
        assert!(requests.len() < 2000, "Download did not converge");
        let request = request(&frame);
        let response = device.reply(&request);
        requests.push(request);
        let output = receive(adapter, response);
        assert!(output.pending_tx.len() <= 1);
        assert!(!output.protocol_events.iter().any(|event| matches!(event, ProtocolEvent::MavlinkParameterActivity(event) if event.state == "error")), "{:?}", output.protocol_events);
        for event in &output.protocol_events {
            if let ProtocolEvent::MavlinkParameterDefinitions(event) = event {
                definitions.push(event.clone());
            }
        }
        pending.extend(output.pending_tx);
    }
    assert!(!adapter.parameters.hammer.busy());
    (requests, definitions)
}
fn first_snapshot(adapter: &mut MavlinkAdapter, device: &mut Device) -> Request {
    let mut frames = start(adapter);
    loop {
        assert_eq!(frames.len(), 1);
        let request = request(&frames[0]);
        if request.operation as u8 == 5 {
            return request;
        }
        frames = receive(adapter, device.reply(&request)).pending_tx;
    }
}
fn error(output: &ProtocolOutput) -> String {
    output
        .protocol_events
        .iter()
        .find_map(|event| match event {
            ProtocolEvent::MavlinkParameterActivity(event) if event.state == "error" => {
                event.message.clone()
            }
            _ => None,
        })
        .expect("Expected a download error")
}

struct CacheDirectory(PathBuf);
impl CacheDirectory {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!(
            "uav-hammer-cache-{}-{}",
            std::process::id(),
            next_request_id()
        )))
    }
}
impl Drop for CacheDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn refresh_starts_with_info_and_zero_bulk_fields() {
    let mut adapter = MavlinkAdapter::new();
    let frames = adapter
        .start_parameter_refresh(Some(&json!({
            "protocol": "hammer", "systemId": 1, "componentId": 1
        })))
        .unwrap();
    assert_eq!(frames.len(), 1);
    let first = request(&frames[0]);
    assert_eq!(first.operation as u8, 3);
    assert_eq!(
        (
            first.parameter,
            first.field as u8,
            first.mavtype as u8,
            first.offset,
            first.length
        ),
        (0, 0, 0, 0, 0)
    );
    assert_eq!(first.data, [0; 224]);
}

#[test]
fn cold_download_caches_definitions_and_warm_download_only_refreshes_values() {
    let mut adapter = MavlinkAdapter::new();
    let mut device = Device::numbers(234);
    let frames = start(&mut adapter);
    let requests = finish(&mut adapter, &mut device, frames);
    let expected = 1 + device.compressed.len().div_ceil(224) + device.values.len().div_ceil(224);
    assert_eq!(requests.len(), expected);
    assert_eq!(adapter.parameters.hammer.records.len(), 234);
    assert_eq!(adapter.parameters.hammer.records[&1233].value, json!(233));
    let first_id = requests
        .iter()
        .find(|request| request.operation as u8 == 5)
        .unwrap()
        .request_id;
    device.values[..4].copy_from_slice(&900u32.to_le_bytes());
    let frames = start(&mut adapter);
    let warm = finish(&mut adapter, &mut device, frames);
    assert_eq!(warm.len(), 1 + device.values.len().div_ceil(224));
    assert!(warm
        .iter()
        .all(|request| matches!(request.operation as u8, 3 | 5 | 6)));
    assert_ne!(warm[1].request_id, first_id);
    assert_eq!(adapter.parameters.hammer.records[&1000].value, json!(900));
    println!("234 parameters: metadata={} bytes, snapshot={} bytes, cold={} requests, cached={} requests", device.compressed.len(), device.values.len(), requests.len(), warm.len());
}

#[test]
fn values_from_one_capture_are_published_together_even_if_the_device_changes() {
    let mut adapter = MavlinkAdapter::new();
    let mut device = Device::numbers(234);
    let first = first_snapshot(&mut adapter, &mut device);
    let output = receive(&mut adapter, device.reply(&first));
    assert!(output
        .protocol_events
        .iter()
        .all(|event| !matches!(event, ProtocolEvent::MavlinkParameter(_))));
    device.values.fill(0xff);
    finish(&mut adapter, &mut device, output.pending_tx);
    assert_eq!(adapter.parameters.hammer.records[&1233].value, json!(233));
}

#[test]
fn stale_snapshot_discards_partial_bytes_and_restarts_with_a_new_id() {
    let mut adapter = MavlinkAdapter::new();
    let mut device = Device::numbers(130);
    let first = first_snapshot(&mut adapter, &mut device);
    let output = receive(&mut adapter, device.reply(&first));
    let old = request(&output.pending_tx[0]);
    let output = receive(&mut adapter, answer(&old, 0, 0, 11, &[], 0, 0));
    let fresh = request(&output.pending_tx[0]);
    assert_eq!(fresh.operation as u8, 5);
    assert_ne!(first.request_id, fresh.request_id);
    assert!(adapter
        .parameters
        .hammer
        .bulk
        .as_ref()
        .unwrap()
        .bytes
        .is_empty());
    assert!(receive(&mut adapter, device.reply(&old))
        .pending_tx
        .is_empty());
    device.values.fill(0);
    finish(&mut adapter, &mut device, output.pending_tx);
    assert!(adapter
        .parameters
        .hammer
        .records
        .values()
        .all(|param| param.value == json!(0)));
}

#[test]
fn repeated_stale_snapshots_stop_instead_of_looping() {
    let mut adapter = MavlinkAdapter::new();
    let mut device = Device::numbers(1);
    let mut current = first_snapshot(&mut adapter, &mut device);
    for _ in 0..2 {
        let output = receive(&mut adapter, answer(&current, 0, 0, 11, &[], 0, 0));
        current = request(&output.pending_tx[0]);
    }
    let output = receive(&mut adapter, answer(&current, 0, 0, 11, &[], 0, 0));
    assert!(error(&output).contains("repeatedly replaced"));
    assert!(!adapter.parameters.hammer.busy());
}

#[test]
fn retries_keep_identical_snapshot_and_page_frames_and_cancel_waits_for_the_pending_reply() {
    let mut adapter = MavlinkAdapter::new();
    let mut device = Device::numbers(130);
    let first = first_snapshot(&mut adapter, &mut device);
    let pending = adapter.parameters.hammer.pending.as_ref().unwrap().clone();
    let timeout = adapter.parameters.hammer.read_timeout_ms.unwrap();
    assert!(timeout >= 200 && timeout <= 2000);
    assert!(adapter
        .on_idle(pending.sent_at + timeout - 1)
        .pending_tx
        .is_empty());
    assert_eq!(
        adapter.on_idle(pending.sent_at + timeout).pending_tx,
        vec![pending.frame]
    );
    let output = receive(&mut adapter, device.reply(&first));
    let page = request(&output.pending_tx[0]);
    assert!(adapter.parameters.hammer.read_timeout_ms.unwrap() > timeout);
    let pending = adapter.parameters.hammer.pending.as_ref().unwrap().clone();
    assert_eq!(
        adapter.on_idle(pending.sent_at + 2001).pending_tx,
        output.pending_tx
    );
    adapter.cancel_parameter_refresh(None).unwrap();
    assert!(adapter.parameters.hammer.busy());
    let output = receive(&mut adapter, device.reply(&page));
    assert!(output.pending_tx.is_empty());
    assert!(!adapter.parameters.hammer.busy());
    assert!(adapter.parameters.hammer.records.is_empty());
}

#[test]
fn corrupt_metadata_hash_or_gzip_never_populates_the_parameter_cache() {
    for corrupt_hash in [false, true] {
        let mut adapter = MavlinkAdapter::new();
        let mut device = Device::numbers(8);
        let first = request(&start(&mut adapter)[0]);
        let mut info = device.info(&first);
        if corrupt_hash {
            info.data[16] ^= 1;
        } else {
            device.compressed[0] ^= 1;
        }
        let mut pending = receive(&mut adapter, info).pending_tx;
        loop {
            let request = request(&pending[0]);
            let output = receive(&mut adapter, device.reply(&request));
            if output.pending_tx.is_empty() {
                assert!(error(&output).contains(if corrupt_hash { "SHA-256" } else { "gzip" }));
                break;
            }
            pending = output.pending_tx;
        }
        assert!(adapter.parameters.hammer.records.is_empty());
        assert_eq!(adapter.parameters.hammer.cache.retained_bytes(), 0);
    }
}

#[test]
fn metadata_layout_and_numeric_shapes_are_checked_before_use() {
    let device = Device::numbers(2);
    let base: Value = serde_json::from_slice(&device.json).unwrap();
    for mutation in 0..6 {
        let mut invalid = base.clone();
        match mutation {
            0 => invalid["parameters"][1]["id"] = invalid["parameters"][0]["id"].clone(),
            1 => invalid["parameters"][1]["offset"] = json!(3),
            2 => invalid["parameters"][0]["count"] = json!(2),
            3 => invalid["parameters"][0]["default"] = json!([1, 2]),
            4 => invalid["parameters"][0]["type"] = json!(42),
            _ => invalid["value_size"] = json!(9),
        }
        let bytes = serde_json::to_vec(&invalid).unwrap();
        let info = metadata::Info {
            version: 1,
            compressed_bytes: 1,
            json_bytes: bytes.len(),
            value_bytes: 8,
            hash: Sha256::digest(&bytes).into(),
            count: 2,
        };
        assert!(
            metadata::Metadata::parse(&bytes, &info).is_err(),
            "mutation {mutation}"
        );
    }
}

#[test]
fn snapshot_decodes_every_type_and_large_values_stay_read_only() {
    let items = [
        (1, 1, json!(true)),
        (2, 1, json!(i32::MIN)),
        (3, 1, json!(u32::MAX)),
        (4, 2, json!([i64::MIN.to_string(), i64::MAX.to_string()])),
        (5, 1, json!(u64::MAX.to_string())),
        (6, 3, json!([0.25, 0.5, -1.])),
        (7, 256, json!(vec![173; 256])),
        (8, 20, json!("中文 name")),
    ];
    let mut parameters = vec![];
    let mut snapshot = vec![];
    for (index, (kind, count, value)) in items.iter().enumerate() {
        let size = values::width(*kind).unwrap() as u16 * count;
        let default = if *kind == 8 || value.is_array() {
            value.clone()
        } else {
            json!([value])
        };
        parameters.push(json!({ "id": index + 10, "name": format!("typed.{index}"), "type": kind, "count": count,
            "value_size": size, "offset": snapshot.len(), "unit": "", "description": "", "default": default,
            "minimum": null, "maximum": null, "norm_minimum": if *kind == 6 { Some(0.1) } else { None }, "norm_maximum": null }));
        snapshot.extend(values::encode_metadata(*kind, *count, size, value).unwrap());
    }
    let mut device = Device::new(parameters, snapshot);
    let mut adapter = MavlinkAdapter::new();
    let frames = start(&mut adapter);
    finish(&mut adapter, &mut device, frames);
    for (index, (_, _, expected)) in items.iter().enumerate() {
        let record = &adapter.parameters.hammer.records[&(index as u16 + 10)];
        assert_eq!(&record.value, expected);
        assert_eq!(&record.metadata.as_ref().unwrap()["defaultValue"], expected);
    }
    assert_eq!(
        adapter.parameters.hammer.records[&16]
            .metadata
            .as_ref()
            .unwrap()["readOnly"],
        true
    );
    assert_eq!(
        adapter.parameters.hammer.records[&15]
            .metadata
            .as_ref()
            .unwrap()["normLimits"],
        json!([0.1, null])
    );
    assert!(adapter
        .handle_param_set(Some(
            &json!({ "protocol": "hammer", "systemId": 1, "componentId": 1,
        "parameterId": 16, "requestId": "too-large", "value": vec![0; 256] })
        ))
        .unwrap_err()
        .contains("224"));
    let write = json!({ "protocol": "hammer", "systemId": 1, "componentId": 1, "parameterId": 14,
        "requestId": "bulk-set", "value": "18446744073709551614" });
    let frames = adapter.handle_param_set(Some(&write)).unwrap();
    let request = request(&frames[0]);
    assert_eq!(request.parameter, 14);
    assert_eq!(request.operation as u8, 2);
    assert_eq!(&request.data[..8], &(u64::MAX - 1).to_le_bytes());
}

#[test]
fn disk_cache_survives_adapter_replacement_and_repairs_a_corrupt_file() {
    let root = CacheDirectory::new();
    let mut device = Device::numbers(234);
    let mut adapter = MavlinkAdapter::new();
    adapter.parameters.hammer.cache = metadata_cache::MetadataCache::at(root.0.clone());
    let frames = start(&mut adapter);
    finish(&mut adapter, &mut device, frames);
    let mut next = MavlinkAdapter::new();
    next.parameters.hammer.cache = metadata_cache::MetadataCache::at(root.0.clone());
    let frames = start(&mut next);
    assert_eq!(finish(&mut next, &mut device, frames).len(), 6);
    let info = metadata::Info::read(&device.info(&Request::default())).unwrap();
    std::fs::write(
        root.0.join(format!("{}.json", info.key())),
        b"damaged cache",
    )
    .unwrap();
    let mut repaired = MavlinkAdapter::new();
    repaired.parameters.hammer.cache = metadata_cache::MetadataCache::at(root.0.clone());
    let frames = start(&mut repaired);
    assert!(finish(&mut repaired, &mut device, frames)
        .iter()
        .any(|request| request.operation as u8 == 4));
    assert_eq!(
        std::fs::read(root.0.join(format!("{}.json", info.key()))).unwrap(),
        device.json
    );
}

#[test]
fn changing_definitions_invalidates_the_cache_and_an_empty_snapshot_is_valid() {
    let mut adapter = MavlinkAdapter::new();
    let mut device = Device::numbers(2);
    let frames = start(&mut adapter);
    finish(&mut adapter, &mut device, frames);
    let mut changed = Device::numbers(3);
    let frames = start(&mut adapter);
    assert!(finish(&mut adapter, &mut changed, frames)
        .iter()
        .any(|request| request.operation as u8 == 4));
    let mut empty = Device::numbers(0);
    let frames = start(&mut adapter);
    let requests = finish(&mut adapter, &mut empty, frames);
    assert_eq!(requests.last().unwrap().operation as u8, 5);
    assert!(adapter.parameters.hammer.records.is_empty());
}

#[test]
fn invalid_info_and_block_lengths_fail_without_publishing_partial_values() {
    let mut adapter = MavlinkAdapter::new();
    let mut device = Device::numbers(80);
    let first = request(&start(&mut adapter)[0]);
    let mut info = device.info(&first);
    info.data[0] = 2;
    assert!(error(&receive(&mut adapter, info)).contains("Unsupported"));
    let first = first_snapshot(&mut adapter, &mut device);
    let mut reply = device.reply(&first);
    reply.length = 225;
    let output = receive(&mut adapter, reply);
    assert!(error(&output).contains("block"));
    assert!(adapter.parameters.hammer.records.is_empty());
}

#[test]
fn short_blocks_follow_the_returned_lengths_instead_of_fixed_request_counts() {
    let mut adapter = MavlinkAdapter::new();
    let mut device = Device::numbers(80);
    device.block_size = 37;
    let frames = start(&mut adapter);
    let requests = finish(&mut adapter, &mut device, frames);
    assert_eq!(
        requests.len(),
        1 + device.compressed.len().div_ceil(37) + device.values.len().div_ceil(37)
    );
    assert_eq!(adapter.parameters.hammer.records[&1079].value, json!(79));
}

#[test]
fn delayed_pages_with_the_same_snapshot_id_cannot_be_appended_twice() {
    let mut adapter = MavlinkAdapter::new();
    let mut device = Device::numbers(150);
    let first = first_snapshot(&mut adapter, &mut device);
    let first_reply = device.reply(&first);
    let output = receive(&mut adapter, first_reply.clone());
    let second = request(&output.pending_tx[0]);
    let second_reply = device.reply(&second);
    let output = receive(&mut adapter, second_reply.clone());
    assert!(receive(&mut adapter, first_reply).pending_tx.is_empty());
    assert!(receive(&mut adapter, second_reply).pending_tx.is_empty());
    finish(&mut adapter, &mut device, output.pending_tx);
    assert_eq!(adapter.parameters.hammer.records[&1149].value, json!(149));
}
