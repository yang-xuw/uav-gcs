//! HLOG embedded schema and scalar record decoding.
use super::{HLOG_FORMAT_VERSION, SCHEMA_RECORD_ID};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum HlogScalarType {
    Float,
    Uint8,
    Uint16,
    Uint32,
    Int8,
    Int16,
    Int32,
}

impl HlogScalarType {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "float" => Ok(Self::Float),
            "uint8" => Ok(Self::Uint8),
            "uint16" => Ok(Self::Uint16),
            "uint32" => Ok(Self::Uint32),
            "int8" => Ok(Self::Int8),
            "int16" => Ok(Self::Int16),
            "int32" => Ok(Self::Int32),
            _ => Err(format!("Unsupported HLOG field type: {value}")),
        }
    }

    pub(super) fn size(self) -> usize {
        match self {
            Self::Float | Self::Uint32 | Self::Int32 => 4,
            Self::Uint16 | Self::Int16 => 2,
            Self::Uint8 | Self::Int8 => 1,
        }
    }
}

/// One scalar of a record payload. Its keys are built once per schema, not per record.
#[derive(Debug, Clone)]
pub(super) struct HlogValueDefinition {
    pub(super) scalar_type: HlogScalarType,
    pub(super) offset: usize,
    /// The field name, with a one-based element suffix for arrays.
    pub(super) local_key: String,
    /// `hlog.<record>.<local key>`
    pub(super) channel_key: String,
}

#[derive(Debug, Clone)]
pub(super) struct HlogRecordDefinition {
    pub(super) id: u16,
    pub(super) name: String,
    /// `hlog.<record>`
    pub(super) message_key: String,
    pub(super) rate_hz: Option<u16>,
    pub(super) payload_size: usize,
    pub(super) values: Vec<HlogValueDefinition>,
}

impl HlogRecordDefinition {
    pub(super) fn memory_bytes(&self) -> usize {
        256 + self.name.capacity()
            + self.message_key.capacity()
            + self
                .values
                .iter()
                .map(|value| 128 + value.local_key.capacity() + value.channel_key.capacity())
                .sum::<usize>()
    }
}

#[derive(Debug)]
pub(super) struct HlogSchema {
    /// Definitions in schema order; parser state for a schema is indexed the same way.
    pub(super) records: Vec<HlogRecordDefinition>,
    indices: HashMap<u16, usize>,
}

impl HlogSchema {
    pub(super) fn index(&self, id: u16) -> Option<usize> {
        self.indices.get(&id).copied()
    }

    pub(super) fn record(&self, id: u16) -> Option<&HlogRecordDefinition> {
        self.index(id).map(|index| &self.records[index])
    }
}

#[derive(Debug)]
struct HlogRecordBuilder {
    id: u16,
    name: Option<String>,
    rate_hz: Option<u16>,
    fields: Vec<(String, HlogScalarType, usize)>,
}

impl HlogRecordBuilder {
    fn finish(self) -> Result<HlogRecordDefinition, String> {
        if self.id <= SCHEMA_RECORD_ID {
            return Err(format!(
                "HLOG data record id {} must be greater than {}",
                self.id, SCHEMA_RECORD_ID
            ));
        }

        let name = self
            .name
            .filter(|name| !name.is_empty())
            .ok_or_else(|| format!("HLOG record {} is missing a name", self.id))?;
        let message_key = format!("hlog.{name}");
        let mut values = Vec::new();
        let mut field_names = HashSet::new();
        let mut offset = 0usize;

        for (field_name, scalar_type, count) in self.fields {
            if !field_names.insert(field_name.clone()) {
                return Err(format!(
                    "HLOG record {name} contains duplicate field {field_name}"
                ));
            }
            let field_size = scalar_type
                .size()
                .checked_mul(count)
                .ok_or_else(|| format!("HLOG field {name}.{field_name} is too large"))?;
            // An oversized record is rejected below; do not build keys for it.
            if offset.saturating_add(field_size) <= u16::MAX as usize {
                for index in 0..count {
                    let local_key = if count == 1 {
                        field_name.clone()
                    } else {
                        format!("{field_name}.{}", index + 1)
                    };
                    values.push(HlogValueDefinition {
                        scalar_type,
                        offset: offset + index * scalar_type.size(),
                        channel_key: format!("{message_key}.{local_key}"),
                        local_key,
                    });
                }
            }
            offset = offset
                .checked_add(field_size)
                .ok_or_else(|| format!("HLOG record {name} payload is too large"))?;
        }

        if offset > u16::MAX as usize {
            return Err(format!(
                "HLOG record {name} payload size {offset} exceeds the protocol limit"
            ));
        }

        Ok(HlogRecordDefinition {
            id: self.id,
            name,
            message_key,
            rate_hz: self.rate_hz,
            payload_size: offset,
            values,
        })
    }
}

fn parse_field_type(value: &str) -> Result<(HlogScalarType, usize), String> {
    let value = value.trim();
    if let Some(open_index) = value.find('[') {
        if !value.ends_with(']') || open_index == 0 {
            return Err(format!("Invalid HLOG array field type: {value}"));
        }
        let scalar_type = HlogScalarType::parse(value[..open_index].trim())?;
        let count_text = &value[open_index + 1..value.len() - 1];
        let count = count_text
            .trim()
            .parse::<usize>()
            .map_err(|_| format!("Invalid HLOG array length in field type: {value}"))?;
        if count == 0 {
            return Err(format!(
                "HLOG array length must be greater than zero: {value}"
            ));
        }
        Ok((scalar_type, count))
    } else {
        Ok((HlogScalarType::parse(value)?, 1))
    }
}

pub(super) fn parse_schema_text(text: &str) -> Result<HlogSchema, String> {
    let mut saw_hlog_format = false;
    let mut schema_version = None;
    let mut current_record: Option<HlogRecordBuilder> = None;
    let mut in_fields = false;
    let mut schema = HlogSchema {
        records: Vec::new(),
        indices: HashMap::new(),
    };
    let mut record_names = HashSet::new();

    let finish_record = |builder: HlogRecordBuilder,
                         schema: &mut HlogSchema,
                         record_names: &mut HashSet<String>|
     -> Result<(), String> {
        let definition = builder.finish()?;
        if !record_names.insert(definition.name.clone()) {
            return Err(format!(
                "HLOG schema contains duplicate record name {}",
                definition.name
            ));
        }
        let id = definition.id;
        if schema.indices.insert(id, schema.records.len()).is_some() {
            return Err(format!("HLOG schema contains duplicate record id {id}"));
        }
        schema.records.push(definition);
        Ok(())
    };

    for raw_line in text.lines() {
        let line_without_comment = raw_line.split('#').next().unwrap_or("");
        let trimmed_start = line_without_comment.trim_start();
        let indent = line_without_comment
            .len()
            .saturating_sub(trimmed_start.len());
        let line = trimmed_start.trim_end();
        if line.is_empty() {
            continue;
        }

        if indent == 0 {
            if let Some(value) = line.strip_prefix("format:") {
                saw_hlog_format = value.trim() == "hlog";
            } else if let Some(value) = line.strip_prefix("version:") {
                schema_version = Some(
                    value
                        .trim()
                        .parse::<u16>()
                        .map_err(|_| format!("Invalid HLOG schema version: {}", value.trim()))?,
                );
            }
        }

        if indent <= 2 {
            if let Some(value) = line.strip_prefix("- id:") {
                if let Some(builder) = current_record.take() {
                    finish_record(builder, &mut schema, &mut record_names)?;
                }
                let id = value
                    .trim()
                    .parse::<u16>()
                    .map_err(|_| format!("Invalid HLOG record id: {}", value.trim()))?;
                current_record = Some(HlogRecordBuilder {
                    id,
                    name: None,
                    rate_hz: None,
                    fields: Vec::new(),
                });
                in_fields = false;
                continue;
            }
        }

        let Some(builder) = current_record.as_mut() else {
            continue;
        };

        if line == "fields:" {
            in_fields = true;
            continue;
        }

        if in_fields && indent > 2 {
            if let Some(field) = line.strip_prefix("- ") {
                let (field_name, field_type) = field
                    .split_once(':')
                    .ok_or_else(|| format!("Invalid HLOG field definition: {line}"))?;
                let field_name = field_name.trim();
                if field_name.is_empty() {
                    return Err("HLOG field name cannot be empty".into());
                }
                let (scalar_type, count) = parse_field_type(field_type)?;
                builder
                    .fields
                    .push((field_name.to_string(), scalar_type, count));
            }
            continue;
        }

        if let Some(value) = line.strip_prefix("name:") {
            builder.name = Some(value.trim().to_string());
        } else if let Some(value) = line.strip_prefix("rate_hz:") {
            builder.rate_hz = Some(
                value
                    .trim()
                    .parse::<u16>()
                    .map_err(|_| format!("Invalid HLOG rate_hz: {}", value.trim()))?,
            );
        }
    }

    if let Some(builder) = current_record.take() {
        finish_record(builder, &mut schema, &mut record_names)?;
    }

    if !saw_hlog_format {
        return Err("Schema format must be hlog".into());
    }
    if schema_version != Some(HLOG_FORMAT_VERSION) {
        return Err(format!(
            "Unsupported HLOG schema version: {}",
            schema_version
                .map(|version| version.to_string())
                .unwrap_or_else(|| "missing".into())
        ));
    }
    if schema.records.is_empty() {
        return Err("HLOG schema contains no data records".into());
    }

    Ok(schema)
}

/// Decodes a record's scalars in schema order into `values`, which is left
/// unchanged when the payload does not match the definition.
pub(super) fn decode_values(
    definition: &HlogRecordDefinition,
    payload: &[u8],
    values: &mut Vec<f64>,
) -> Result<(), String> {
    if payload.len() != definition.payload_size {
        return Err(format!(
            "{} payload length is {} bytes; schema expects {}",
            definition.name,
            payload.len(),
            definition.payload_size
        ));
    }
    values.clear();
    values.extend(
        definition
            .values
            .iter()
            .map(|value| read_scalar(payload, value.offset, value.scalar_type)),
    );
    Ok(())
}

/// Reads one scalar inside a payload whose length matches its definition.
fn read_scalar(payload: &[u8], offset: usize, scalar_type: HlogScalarType) -> f64 {
    let bytes = &payload[offset..offset + scalar_type.size()];
    match scalar_type {
        HlogScalarType::Float => f32::from_le_bytes(bytes.try_into().unwrap()) as f64,
        HlogScalarType::Uint8 => bytes[0] as f64,
        HlogScalarType::Uint16 => u16::from_le_bytes(bytes.try_into().unwrap()) as f64,
        HlogScalarType::Uint32 => u32::from_le_bytes(bytes.try_into().unwrap()) as f64,
        HlogScalarType::Int8 => (bytes[0] as i8) as f64,
        HlogScalarType::Int16 => i16::from_le_bytes(bytes.try_into().unwrap()) as f64,
        HlogScalarType::Int32 => i32::from_le_bytes(bytes.try_into().unwrap()) as f64,
    }
}
