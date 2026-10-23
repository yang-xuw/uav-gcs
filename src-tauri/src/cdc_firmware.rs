//! FWUP v1 firmware updates over USB CDC, independent of the PX4 bootloader protocol.
mod connection;
mod package;
pub(crate) mod runtime;
mod transfer;
mod types;
mod wire;
pub use runtime::CdcFirmwareState;

#[derive(Debug)]
pub enum Error {
    Io(std::io::Error),
    Protocol(String),
    Invalid(String),
    Device {
        status: u32,
        state: u32,
        next_offset: u32,
    },
    Cancelled,
}

impl Error {
    fn transport_failure(&self) -> bool {
        matches!(self, Self::Io(_) | Self::Protocol(_))
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(f, "CDC I/O error: {error}"),
            Self::Protocol(message) | Self::Invalid(message) => f.write_str(message),
            Self::Cancelled => f.write_str("Update cancelled"),
            Self::Device {
                status,
                state,
                next_offset,
            } => {
                let message = match status {
                    1 => "PROTOCOL_ERROR: frame or CRC rejected",
                    2 => "INVALID_COMMAND: command is not supported",
                    3 => "INVALID_PAYLOAD: request data was rejected",
                    4 => "INVALID_STATE: command is not allowed in the current state",
                    5 => "BUSY: another package or a completed update owns this session; inspect the device before aborting or rebooting",
                    6 => "INVALID_FIRMWARE: package format or capacity was rejected",
                    7 => "POLICY_REJECTED: target, hardware revision or firmware version was rejected",
                    8 => "FLASH_ERROR: flash programming failed",
                    9 => "VERIFY_ERROR: firmware verification or commit failed",
                    10 => "OFFSET_ERROR: device expects a different body offset",
                    11 => "INTERNAL_ERROR: device reported an internal error",
                    12 => "STALE_SESSION: upgrade session has expired",
                    13 => "DATA_CONFLICT: repeated data differs from the previously accepted block",
                    _ => "Unknown device status",
                };
                write!(
                    f,
                    "{message} (status {status}, state {state}, offset {next_offset})"
                )
            }
        }
    }
}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}
impl From<serialport::Error> for Error {
    fn from(error: serialport::Error) -> Self {
        Self::Io(error.into())
    }
}

type Result<T> = std::result::Result<T, Error>;

#[cfg(test)]
#[path = "../../test/rust/cdc_firmware/support.rs"]
mod test_support;
