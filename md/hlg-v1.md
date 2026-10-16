# HLG v1 file format

HLG files contain selected Hammer topic values. This document specifies the
on-disk v1 format so a reader can decode a file without the firmware source,
the recording YAML, or the original `.msg` files. The application-generated JSON
schema is embedded in every file. All multibyte integers and IEEE 754 floats are
little-endian. There is no alignment or padding, including at storage-sector
boundaries.

An HLG file is a 28-byte header, followed by `schema_size` JSON bytes, then
zero or more records. The file extension is `.hlg`; its spelling is not part of
the binary format.

## File header

The first 28 bytes are:

| Offset | Bytes | Field | Value |
| ---: | ---: | --- | --- |
| 0 | 4 | magic | Bytes `48 4c 47 00` (`HLG\0`) |
| 4 | 2 | version | Unsigned `1` |
| 6 | 2 | header_size | Unsigned `28` |
| 8 | 8 | start_boot_us | Unsigned monotonic microseconds since boot when this file was opened |
| 16 | 4 | schema_size | Unsigned JSON byte count, at most 65536 |
| 20 | 4 | schema_crc32 | CRC of the exact JSON bytes |
| 24 | 4 | header_crc32 | CRC of header bytes 0 through 23 |

There is no flags field in v1. The schema follows immediately, encoded as UTF-8
JSON without a NUL terminator. `schema_size` counts its bytes, not characters.

## Embedded schema

The JSON object has these members:

| Member | Meaning |
| --- | --- |
| `format` | String `"hlg"` |
| `version` | Number `1` |
| `time_base` | String `"boot_us"` |
| `topic_schema_fingerprint` | SHA-256 hex fingerprint of the generated topic schema; useful for identifying the firmware schema, not required for decoding |
| `records` | Array mapping topic record IDs to topic names, message types, and recording policy |
| `types` | Array of message definitions needed by `records`, including nested types |

Each `records` entry has `id` (integer from 1 to 65532), `topic` (fully
qualified topic name), `type` (name of an entry in `types`), and `mode`
(`"all"` or `"sample"`). A sample entry also has integer `rate_hz`. Each
`types` entry has `name` and an ordered `fields` array. Every field has `name`,
`type`, `array_length`, and `comment`. `array_length` is `null` for a scalar or
a positive integer for a fixed array, including a one-element array. `comment`
is descriptive metadata and does not affect decoding. The field `type` is one
of the scalar names below or another `types[].name` for a nested message.

For example, this is a valid schema shown with whitespace for readability; the
generator writes compact JSON and CRCs those exact bytes:

```json
{
  "format": "hlg",
  "version": 1,
  "time_base": "boot_us",
  "topic_schema_fingerprint": "0000000000000000000000000000000000000000000000000000000000000000",
  "records": [
    {"id": 1, "topic": "hammer.imu", "type": "Imu", "mode": "sample", "rate_hz": 50}
  ],
  "types": [
    {"name": "Imu", "fields": [
      {"name": "timestamp", "type": "uint64", "array_length": null, "comment": "[us]"},
      {"name": "accel", "type": "float32", "array_length": 3, "comment": "[m/s^2]"}
    ]}
  ]
}
```

The all-zero fingerprint is illustrative. A decoder must use the embedded
`records` and `types`; IDs and field layouts can change between firmware builds.

## Records

After the schema, each record contains:

| Offset | Bytes | Field |
| ---: | ---: | --- |
| 0 | 2 | Unsigned record ID |
| 2 | 2 | Unsigned payload length, at most 4088 |
| 4 | length | payload |
| 4 + length | 4 | CRC of the preceding `4 + length` record bytes |

Each complete record occupies `8 + length` bytes. IDs `1..65532` identify
topics through the embedded schema; IDs are assigned in YAML order and are
file-local. ID `0` is a loss record. IDs `65533` and `65534` are parameter
records, even though they have no entries in the topic schema. ID `65535` with
length zero is the normal end marker; its CRC still covers the four
ID-and-length bytes. A reader can skip an unknown ID using its length after
validating its CRC.

### Topic payloads

The payload contains the fields of the record's `type` in schema declaration
order. Scalars use these encodings:

| Type | Bytes | Encoding |
| --- | ---: | --- |
| `bool` | 1 | `0` for false, `1` for true |
| `int8`, `int16`, `int32`, `int64` | 1, 2, 4, 8 | Two's-complement signed integer |
| `uint8`, `uint16`, `uint32`, `uint64` | 1, 2, 4, 8 | Unsigned integer |
| `float32`, `float64` | 4, 8 | IEEE 754 binary32 or binary64 |

A fixed array writes exactly `array_length` elements in index order. A nested
message recursively writes its own fields in declaration order. No array
lengths, field names, C-structure padding, or extra timestamps are written in
topic payloads. For the example schema, the payload is 20 bytes: eight for
`timestamp` followed by three four-byte floats. The root message's
`timestamp`, when present, is an ordinary field. Record order is encoder order
and need not match timestamp order across topics. For a known topic ID, a
decoder should consume exactly the advertised payload length.

### Loss and end records

The ID-0 loss payload is exactly 16 bytes, in this order: `uint64 timestamp`
(boot microseconds when the loss was observed), `uint16 affected_id` (the topic
record ID), `uint16 reason`, and `uint32 count`. Reason `1` means topic history
was overwritten before the recorder read it. Deliberate coalescing in sample
mode is not emitted as a loss record. A recorder buffer failure terminates the
file without an end marker and is reported by runtime status.

The ID-65535 end record has length zero and an eight-byte total size. Only a
valid end record means the writer closed the file normally.

### Parameter snapshots

Parameter snapshots are optional and are written only when an application
explicitly requests one. They do not change the embedded topic schema. One
snapshot is an ID-65534 header immediately followed by the specified number
of ID-65533 parameter records, with no other records interleaved. The snapshot
header payload is exactly ten bytes: `uint64 timestamp` (boot microseconds when
current RAM values were captured), then `uint16 parameter_count`. The count is
positive. A new header starts each new snapshot. A partial sequence is an
incomplete snapshot and must not be treated as a complete parameter set.

Each ID-65533 payload is:

| Offset | Bytes | Field |
| ---: | ---: | --- |
| 0 | 2 | `parameter_id` (`uint16`, neither 0 nor 65535) |
| 2 | 1 | `value_type` |
| 3 | 2 | `name_size` (`uint16`) |
| 5 | `name_size` | UTF-8 parameter name, without a NUL terminator |
| `5 + name_size` | Remaining bytes | Current RAM value |

The outer record length supplies the value byte count:
`value_size = payload_length - 5 - name_size`. The type codes are fixed for
v1: `1=bool`, `2=int32`, `3=uint32`, `4=int64`, `5=uint64`, `6=float32`,
`7=bytes`, `8=string`. Numeric values use the scalar encodings above; multiple
elements are concatenated, so their count is `value_size / scalar_width`.
`bytes` stores its fixed number of raw bytes. `string` stores its complete
fixed-capacity byte array, including a NUL terminator and any trailing bytes;
the text ends at the first NUL. Parameter names, IDs, types, and values are
therefore available from these records without a parameter schema or YAML file.

## CRC and incomplete files

All CRC fields use CRC-32/ISO-HDLC: reflected polynomial `0xEDB88320`, initial
register `0xffffffff`, and final XOR `0xffffffff` (equivalent to Python's
`binascii.crc32(data)`). CRC values themselves are stored as little-endian
`uint32`. The header CRC excludes its own field; the schema CRC covers exactly
`schema_size` bytes; each record CRC excludes its own field.

A reader must reject an incomplete or invalid header/schema. After a valid
schema, a truncated final record can be discarded as an incomplete tail after
power loss. A complete record with a bad CRC is invalid and must not be decoded.
End of file without a valid end marker indicates an unclean close.

## Recording policy

An application configures `all` for every retained generation, or `sample` with
`rate_hz` for the latest value at a nominal rate. The implementation uses a
sampling period of `round(1000000 / rate_hz)` boot microseconds. The current
`flying_hammer` application starts recording on arm and stops on disarm; its
shell also permits manual start/stop while disarmed. The writer calls
`fs_sync()` about once per second and on clean stop or rotation. A full card
or I/O error stops recording without deleting existing files. The current
writer rotates before a queued data block would make a file exceed
1,000,000,000 bytes, then starts a new file with a fresh header and schema.
These choices describe the recorder implementation, not additional v1 wire
fields.
