use super::{values, Response, MAX_TEXT_BYTES};
use crate::session::types::MavlinkParameterValueEvent;
use flate2::read::GzDecoder;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::Read;

pub(super) const MAX_METADATA_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone, Debug)]
pub(super) struct Info {
    pub version: u16,
    pub compressed_bytes: usize,
    pub json_bytes: usize,
    pub value_bytes: usize,
    pub hash: [u8; 32],
    pub count: u16,
}

impl Info {
    pub fn read(response: &Response) -> Result<Self, String> {
        if response.length != 48 || response.total_size != 48 {
            return Err("INFO must contain exactly 48 bytes".into());
        }
        let data = &response.data;
        let version = u16::from_le_bytes(data[..2].try_into().unwrap());
        if version != 1 || data[2] != 1 || data[3] != 0 {
            return Err("Unsupported parameter metadata format or encoding".into());
        }
        let size =
            |offset| u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap()) as usize;
        let info = Self {
            version,
            compressed_bytes: size(4),
            json_bytes: size(8),
            value_bytes: size(12),
            hash: data[16..48].try_into().unwrap(),
            count: response.param_count,
        };
        if info.compressed_bytes == 0
            || info.compressed_bytes > MAX_METADATA_BYTES
            || info.json_bytes == 0
            || info.json_bytes > MAX_METADATA_BYTES
            || info.value_bytes < info.count as usize
            || info.value_bytes > info.count as usize * 256
        {
            return Err("Invalid or excessive parameter metadata/snapshot lengths".into());
        }
        Ok(info)
    }

    pub fn key(&self) -> String {
        format!(
            "v{}-{}",
            self.version,
            self.hash
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        )
    }

    pub fn verify_json(&self, bytes: &[u8]) -> Result<(), String> {
        if bytes.len() != self.json_bytes {
            return Err("Parameter metadata JSON length does not match INFO".into());
        }
        if Sha256::digest(bytes)[..] != self.hash {
            return Err("Parameter metadata SHA-256 does not match INFO".into());
        }
        Ok(())
    }

    pub fn decompress(&self, compressed: &[u8]) -> Result<Vec<u8>, String> {
        if compressed.len() != self.compressed_bytes {
            return Err("Incomplete compressed parameter metadata".into());
        }
        let mut bytes = Vec::new();
        GzDecoder::new(compressed)
            .take(self.json_bytes as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("Invalid parameter metadata gzip: {error}"))?;
        self.verify_json(&bytes)?;
        Ok(bytes)
    }
}

#[derive(Deserialize)]
struct RawMetadata {
    format_version: u16,
    value_size: usize,
    parameters: Vec<RawParameter>,
}

#[derive(Deserialize)]
struct RawParameter {
    id: u16,
    name: String,
    #[serde(rename = "type")]
    kind: u8,
    count: u16,
    value_size: u16,
    offset: usize,
    unit: String,
    description: String,
    default: Value,
    #[serde(default)]
    minimum: Value,
    #[serde(default)]
    maximum: Value,
    #[serde(default)]
    norm_minimum: Option<f64>,
    #[serde(default)]
    norm_maximum: Option<f64>,
}

pub(super) struct Parameter {
    pub id: u16,
    pub name: String,
    pub kind: u8,
    pub count: u16,
    pub size: u16,
    pub offset: usize,
    pub metadata: Value,
}

pub(super) struct Metadata {
    pub parameters: Vec<Parameter>,
    pub value_bytes: usize,
    json_bytes: usize,
}

impl Metadata {
    pub fn parse(bytes: &[u8], info: &Info) -> Result<Self, String> {
        info.verify_json(bytes)?;
        let raw: RawMetadata = serde_json::from_slice(bytes)
            .map_err(|error| format!("Invalid parameter metadata JSON: {error}"))?;
        if raw.format_version != info.version
            || raw.value_size != info.value_bytes
            || raw.parameters.len() != info.count as usize
        {
            return Err("Parameter directory format, count or layout disagrees with INFO".into());
        }
        let mut ids = HashSet::new();
        let mut offset = 0usize;
        let mut parameters = Vec::with_capacity(raw.parameters.len());
        for entry in raw.parameters {
            if !ids.insert(entry.id) {
                return Err("Duplicate stable parameter ID in metadata".into());
            }
            if entry.name.is_empty()
                || [&entry.name, &entry.unit, &entry.description]
                    .iter()
                    .any(|text| text.len() > MAX_TEXT_BYTES)
            {
                return Err("Empty parameter name or excessive parameter text".into());
            }
            if entry.offset != offset
                || entry.count == 0
                || entry.value_size == 0
                || entry.value_size > 256
                || values::width(entry.kind).map(|width| width * entry.count as usize)
                    != Some(entry.value_size as usize)
            {
                return Err(format!("Invalid parameter layout or type: {}", entry.name));
            }
            offset = offset
                .checked_add(entry.value_size as usize)
                .ok_or("Parameter offsets overflow")?;
            if offset > info.value_bytes {
                return Err("Parameter extends beyond the value snapshot".into());
            }
            let normalize = |value: &Value| {
                normalize_value(&entry, value).map_err(|error| format!("{}: {error}", entry.name))
            };
            let mut metadata = json!({ "unit": entry.unit, "description": entry.description, "defaultValue": normalize(&entry.default)? });
            if !entry.minimum.is_null() {
                metadata["min"] = normalize(&entry.minimum)?;
            }
            if !entry.maximum.is_null() {
                metadata["max"] = normalize(&entry.maximum)?;
            }
            if entry.norm_minimum.is_some() || entry.norm_maximum.is_some() {
                if [entry.norm_minimum, entry.norm_maximum]
                    .into_iter()
                    .flatten()
                    .any(|n| !n.is_finite() || n < 0.0 || !(n as f32).is_finite())
                    || matches!((entry.norm_minimum, entry.norm_maximum), (Some(low), Some(high)) if low > high)
                {
                    return Err(format!("Invalid norm limits: {}", entry.name));
                }
                metadata["normLimits"] = json!([entry.norm_minimum, entry.norm_maximum]);
            }
            if entry.value_size > 224 {
                metadata["readOnly"] = json!(true);
            }
            parameters.push(Parameter {
                id: entry.id,
                name: entry.name,
                kind: entry.kind,
                count: entry.count,
                size: entry.value_size,
                offset: entry.offset,
                metadata,
            });
        }
        if offset != info.value_bytes {
            return Err("Parameter metadata does not cover the complete snapshot".into());
        }
        Ok(Self {
            parameters,
            value_bytes: info.value_bytes,
            json_bytes: bytes.len(),
        })
    }

    pub fn matches(&self, info: &Info) -> Result<(), String> {
        if self.json_bytes != info.json_bytes
            || self.value_bytes != info.value_bytes
            || self.parameters.len() != info.count as usize
        {
            return Err("Cached parameter layout disagrees with INFO".into());
        }
        Ok(())
    }

    pub fn records(
        &self,
        bytes: &[u8],
        target: (u8, u8),
        timestamp: u64,
    ) -> Result<Vec<MavlinkParameterValueEvent>, String> {
        if bytes.len() != self.value_bytes {
            return Err("Incomplete parameter value snapshot".into());
        }
        self.parameters
            .iter()
            .enumerate()
            .map(|(index, param)| {
                let value = values::decode(
                    param.kind,
                    param.count,
                    param.size,
                    &bytes[param.offset..param.offset + param.size as usize],
                )
                .map_err(|error| format!("{}: {error}", param.name))?;
                Ok(MavlinkParameterValueEvent {
                    name: param.name.clone(),
                    value,
                    param_type: format!("HAMMER_PARAM_TYPE_{}", param.kind),
                    param_index: index as u16,
                    param_count: self.parameters.len() as u16,
                    timestamp_ms: timestamp,
                    system_id: target.0,
                    component_id: target.1,
                    protocol: Some("hammer".into()),
                    parameter_id: Some(param.id),
                    element_count: Some(param.count),
                    value_size: Some(param.size),
                    metadata: Some(param.metadata.clone()),
                    ..Default::default()
                })
            })
            .collect()
    }

    pub fn retained_bytes(&self) -> usize {
        self.parameters.capacity() * std::mem::size_of::<Parameter>()
            + self
                .parameters
                .iter()
                .map(|param| param.name.capacity() + super::value_memory(&param.metadata))
                .sum::<usize>()
    }
}

fn normalize_value(param: &RawParameter, value: &Value) -> Result<Value, String> {
    let value = if param.kind == 8 {
        value.clone()
    } else {
        let array = value
            .as_array()
            .ok_or("Numeric metadata values must be arrays")?;
        if array.len() != param.count as usize {
            return Err("Metadata value has the wrong element count".into());
        }
        let array = array
            .iter()
            .map(|value| {
                if matches!(param.kind, 2 | 3 | 7) && value.is_f64() {
                    if let Some(n) = value.as_f64().filter(|n| {
                        n.fract() == 0.0 && *n >= i32::MIN as f64 && *n <= u32::MAX as f64
                    }) {
                        return json!(n as i64);
                    }
                }
                value.clone()
            })
            .collect::<Vec<_>>();
        if param.count == 1 && param.kind != 7 {
            array[0].clone()
        } else {
            Value::Array(array)
        }
    };
    let bytes = values::encode_metadata(param.kind, param.count, param.value_size, &value)?;
    values::decode(param.kind, param.count, param.value_size, &bytes)
}
