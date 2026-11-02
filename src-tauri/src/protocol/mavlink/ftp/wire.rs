use super::*;
pub(super) const CLOSE: u8 = 1;
pub(super) const LIST: u8 = 3;
pub(super) const OPEN: u8 = 4;
pub(super) const READ: u8 = 5;
pub(super) const REMOVE: u8 = 8;
pub(super) const BURST: u8 = 15;

pub(super) fn encode(
    target: (u8, u8),
    sequence: u16,
    tx_sequence: u8,
    session: u8,
    opcode: u8,
    offset: u32,
    size: u8,
    data: &[u8],
) -> Vec<u8> {
    let mut message = FILE_TRANSFER_PROTOCOL_DATA {
        target_system: target.0,
        target_component: target.1,
        ..Default::default()
    };
    message.payload[..2].copy_from_slice(&sequence.to_le_bytes());
    message.payload[2] = session;
    message.payload[3] = opcode;
    message.payload[4] = size;
    message.payload[8..12].copy_from_slice(&offset.to_le_bytes());
    message.payload[12..12 + data.len()].copy_from_slice(data);
    let mut raw = MAVLinkV2MessageRaw::new();
    raw.serialize_message(
        MavHeader {
            system_id: 255,
            component_id: 190,
            sequence: tx_sequence,
        },
        &MavMessage::FILE_TRANSFER_PROTOCOL(message),
    );
    raw.as_slice()[..12 + raw.payload_length() as usize].to_vec()
}

pub(super) struct Reply<'a> {
    pub sequence: u16,
    pub session: u8,
    pub request: u8,
    pub offset: u32,
    pub nak: bool,
    pub complete: bool,
    pub data: &'a [u8],
}
impl<'a> Reply<'a> {
    pub fn decode(payload: &'a [u8; 251]) -> Option<Self> {
        if payload[4] > 239 || !matches!(payload[3], 128 | 129) {
            return None;
        }
        Some(Self {
            sequence: u16::from_le_bytes(payload[..2].try_into().unwrap()),
            session: payload[2],
            request: payload[5],
            offset: u32::from_le_bytes(payload[8..12].try_into().unwrap()),
            nak: payload[3] == 129,
            complete: payload[6] != 0,
            data: &payload[12..12 + payload[4] as usize],
        })
    }
    pub fn error(&self) -> String {
        self.data
            .first()
            .map_or("Malformed FTP NAK: missing error code".into(), |code| {
                delete::ftp_error_message(*code, self.data.get(1).copied())
            })
    }
}
