//! ULog format definitions, nested field sizes, and primitive reads.

use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone)]
pub(super) struct UlgFieldDef {
    pub(super) type_name: String,
    pub(super) name: String,
    pub(super) array_len: usize,
}

#[derive(Debug, Clone)]
pub(super) struct UlgFormatDef {
    pub(super) fields: Vec<UlgFieldDef>,
}

#[derive(Debug, Clone, Copy)]
pub(super) enum UlgPrimitive {
    Bool,
    I8,
    U8,
    I16,
    U16,
    I32,
    U32,
    I64,
    U64,
    Float,
    Double,
    Char,
}

impl UlgPrimitive {
    pub(super) fn from_type_name(type_name: &str) -> Option<Self> {
        match type_name {
            "bool" => Some(Self::Bool),
            "int8_t" => Some(Self::I8),
            "uint8_t" => Some(Self::U8),
            "int16_t" => Some(Self::I16),
            "uint16_t" => Some(Self::U16),
            "int32_t" => Some(Self::I32),
            "uint32_t" => Some(Self::U32),
            "int64_t" => Some(Self::I64),
            "uint64_t" => Some(Self::U64),
            "float" => Some(Self::Float),
            "double" => Some(Self::Double),
            "char" => Some(Self::Char),
            _ => None,
        }
    }

    /// Whether `read_primitive` also reports the raw unsigned value.
    pub(super) fn is_unsigned(self) -> bool {
        matches!(
            self,
            Self::Bool | Self::U8 | Self::U16 | Self::U32 | Self::U64 | Self::Char
        )
    }

    pub(super) fn size(self) -> usize {
        match self {
            Self::Bool | Self::I8 | Self::U8 | Self::Char => 1,
            Self::I16 | Self::U16 => 2,
            Self::I32 | Self::U32 | Self::Float => 4,
            Self::I64 | Self::U64 | Self::Double => 8,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct PrimitiveRead {
    pub(super) value: f64,
    pub(super) unsigned: Option<u64>,
}

#[derive(Debug, Clone)]
pub(super) struct ParsedNumericField {
    pub(super) local_key: String,
    pub(super) value: f64,
    pub(super) unit: Option<&'static str>,
    pub(super) timestamp_us: Option<u64>,
}

pub(super) struct FormatParseContext<'a> {
    pub(super) data: &'a [u8],
    pub(super) visiting: &'a mut HashSet<String>,
    pub(super) fields: &'a mut Vec<ParsedNumericField>,
}

pub(super) fn parse_field_def(raw_field: &str) -> Option<UlgFieldDef> {
    let mut parts = raw_field.split_whitespace();
    let raw_type = parts.next()?;
    let raw_name = parts.next()?;
    if parts.next().is_some() {
        return None;
    }

    let (type_name, type_array_len) = split_array_suffix(raw_type)?;
    let (name, name_array_len) = split_array_suffix(raw_name)?;
    let array_len = match (type_array_len, name_array_len) {
        (Some(type_len), Some(name_len)) if type_len != name_len => return None,
        (Some(type_len), _) => type_len,
        (_, Some(name_len)) => name_len,
        (None, None) => 1,
    };
    Some(UlgFieldDef {
        type_name,
        name,
        array_len,
    })
}

fn split_array_suffix(value: &str) -> Option<(String, Option<usize>)> {
    let Some(open) = value.find('[') else {
        return Some((value.to_string(), None));
    };
    if !value.ends_with(']') || open == 0 {
        return None;
    }
    let len_text = &value[open + 1..value.len() - 1];
    let len = len_text.parse::<usize>().ok()?;
    Some((value[..open].to_string(), Some(len)))
}

pub(super) fn read_primitive(
    buf: &[u8],
    offset: usize,
    primitive: UlgPrimitive,
) -> Result<PrimitiveRead, String> {
    let size = primitive.size();
    if offset + size > buf.len() {
        return Err(format!("Out of bounds reading ULG primitive at {}", offset));
    }

    let read = match primitive {
        UlgPrimitive::Bool => PrimitiveRead {
            value: if buf[offset] == 0 { 0.0 } else { 1.0 },
            unsigned: Some(buf[offset] as u64),
        },
        UlgPrimitive::I8 => PrimitiveRead {
            value: i8::from_le_bytes([buf[offset]]) as f64,
            unsigned: None,
        },
        UlgPrimitive::U8 => PrimitiveRead {
            value: buf[offset] as f64,
            unsigned: Some(buf[offset] as u64),
        },
        UlgPrimitive::I16 => {
            let value = i16::from_le_bytes([buf[offset], buf[offset + 1]]);
            PrimitiveRead {
                value: value as f64,
                unsigned: None,
            }
        }
        UlgPrimitive::U16 => {
            let value = u16::from_le_bytes([buf[offset], buf[offset + 1]]);
            PrimitiveRead {
                value: value as f64,
                unsigned: Some(value as u64),
            }
        }
        UlgPrimitive::I32 => {
            let value = i32::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: None,
            }
        }
        UlgPrimitive::U32 => {
            let value = u32::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: Some(value as u64),
            }
        }
        UlgPrimitive::I64 => {
            let value = i64::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
                buf[offset + 4],
                buf[offset + 5],
                buf[offset + 6],
                buf[offset + 7],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: None,
            }
        }
        UlgPrimitive::U64 => {
            let value = u64::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
                buf[offset + 4],
                buf[offset + 5],
                buf[offset + 6],
                buf[offset + 7],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: Some(value),
            }
        }
        UlgPrimitive::Float => {
            let value = f32::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
            ]);
            PrimitiveRead {
                value: value as f64,
                unsigned: None,
            }
        }
        UlgPrimitive::Double => {
            let value = f64::from_le_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
                buf[offset + 4],
                buf[offset + 5],
                buf[offset + 6],
                buf[offset + 7],
            ]);
            PrimitiveRead {
                value,
                unsigned: None,
            }
        }
        UlgPrimitive::Char => PrimitiveRead {
            value: buf[offset] as f64,
            unsigned: Some(buf[offset] as u64),
        },
    };

    Ok(read)
}

pub(super) fn join_key(prefix: &str, name: &str) -> String {
    if prefix.is_empty() {
        name.to_string()
    } else {
        format!("{}.{}", prefix, name)
    }
}

pub(super) fn is_timestamp_field(name: &str) -> bool {
    matches!(name, "timestamp" | "timestamp_sample" | "time_utc_usec")
}

pub(super) struct UlgValueDecoder<'a> {
    pub(super) formats: &'a HashMap<String, UlgFormatDef>,
}

impl UlgValueDecoder<'_> {
    pub(super) fn parse_format_values(
        &self,
        format: &UlgFormatDef,
        mut offset: usize,
        prefix: &str,
        context: &mut FormatParseContext<'_>,
        allow_omitted_trailing_padding: bool,
    ) -> Result<usize, String> {
        for (field_index, field) in format.fields.iter().enumerate() {
            let field_prefix = join_key(prefix, &field.name);
            let field_size = self.field_size(field, context.visiting)?;

            if field.name.starts_with("_padding") {
                let is_trailing_field = field_index + 1 == format.fields.len();
                if allow_omitted_trailing_padding
                    && is_trailing_field
                    && offset.saturating_add(field_size) > context.data.len()
                {
                    offset = context.data.len();
                } else {
                    offset = offset.saturating_add(field_size);
                }
                continue;
            }

            if let Some(primitive) = UlgPrimitive::from_type_name(&field.type_name) {
                let primitive_size = primitive.size();
                for index in 0..field.array_len {
                    if offset + primitive_size > context.data.len() {
                        return Err(format!("Unexpected end of payload at {}", field_prefix));
                    }

                    if !matches!(primitive, UlgPrimitive::Char) {
                        let read = read_primitive(context.data, offset, primitive)?;
                        let local_key = if field.array_len > 1 {
                            format!("{}.{}", field_prefix, index + 1)
                        } else {
                            field_prefix.clone()
                        };
                        let leaf = field.name.as_str();
                        let is_timestamp = is_timestamp_field(leaf);
                        context.fields.push(ParsedNumericField {
                            local_key,
                            value: if is_timestamp {
                                read.value / 1_000_000.0
                            } else {
                                read.value
                            },
                            unit: if is_timestamp { Some("s") } else { None },
                            timestamp_us: if leaf == "timestamp" {
                                read.unsigned
                            } else {
                                None
                            },
                        });
                    }

                    offset += primitive_size;
                }
            } else {
                let Some(nested_format) = self.formats.get(&field.type_name) else {
                    return Err(format!("Unknown nested ULG type {}", field.type_name));
                };

                for index in 0..field.array_len {
                    let nested_prefix = if field.array_len > 1 {
                        format!("{}.{}", field_prefix, index + 1)
                    } else {
                        field_prefix.clone()
                    };
                    if !context.visiting.insert(field.type_name.clone()) {
                        return Err(format!("Recursive ULG type {}", field.type_name));
                    }
                    offset = self.parse_format_values(
                        nested_format,
                        offset,
                        &nested_prefix,
                        context,
                        false,
                    )?;
                    context.visiting.remove(&field.type_name);
                }
            }
        }

        Ok(offset)
    }

    pub(super) fn field_size(
        &self,
        field: &UlgFieldDef,
        visiting: &mut HashSet<String>,
    ) -> Result<usize, String> {
        if let Some(primitive) = UlgPrimitive::from_type_name(&field.type_name) {
            return Ok(primitive.size().saturating_mul(field.array_len));
        }

        let Some(format) = self.formats.get(&field.type_name) else {
            return Err(format!("Unknown ULG type {}", field.type_name));
        };
        if !visiting.insert(field.type_name.clone()) {
            return Err(format!("Recursive ULG type {}", field.type_name));
        }

        let mut size = 0usize;
        for nested in &format.fields {
            size = size.saturating_add(self.field_size(nested, visiting)?);
        }
        visiting.remove(&field.type_name);

        Ok(size.saturating_mul(field.array_len))
    }
}
