use std::fs::File;
use std::io::{self, BufReader, Read};

use crate::transport::Transport;

pub struct FileTransport {
    reader: BufReader<File>,
    eof: bool,
}

impl FileTransport {
    pub fn open(path: &str) -> Result<Self, String> {
        let file = File::open(path).map_err(|e| format!("Failed to open file {}: {}", path, e))?;
        Ok(Self {
            reader: BufReader::new(file),
            eof: false,
        })
    }
}

impl Transport for FileTransport {
    fn kind(&self) -> &'static str {
        "file"
    }

    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.eof {
            return Ok(0);
        }
        match self.reader.read(buf) {
            Ok(0) => {
                self.eof = true;
                Ok(0)
            }
            other => other,
        }
    }

    fn write_all(&mut self, _data: &[u8]) -> io::Result<()> {
        Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "File transport is read-only",
        ))
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
