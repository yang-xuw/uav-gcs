use super::browser_download::DownloadConnection;
use super::http::{self, Body, BODY_CHUNK};
use super::manifest::Selection;
use super::{random_id, timestamp_ms, TransferService};
use futures_util::{stream, Stream, StreamExt};
use hyper::body::Bytes;
use hyper::{header, Response, StatusCode};
use qrcodegen::{QrCode, QrCodeEcc};
use serde::Serialize;
use std::fmt::Write as _;
use std::io::{self, BufWriter, Read, Write};
use std::net::{Ipv4Addr, SocketAddrV4};
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, Semaphore};
use tokio_util::{io::ReaderStream, sync::CancellationToken};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const LINK_LIFETIME: Duration = Duration::from_secs(15 * 60);
const MAX_DOWNLOADS: usize = 4;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ShareView {
    pub revision: u64,
    pub name: String,
    pub url: String,
    pub expires_at_ms: u64,
    pub qr_rows: Vec<String>,
}

pub(super) struct Share {
    pub token: String,
    pub address: SocketAddrV4,
    pub view: ShareView,
    stop: CancellationToken,
    expires: Instant,
    selection: Selection,
    length: Option<u64>,
    downloads: Arc<Semaphore>,
}

impl Share {
    pub fn new(
        address: SocketAddrV4,
        selection: Selection,
        revision: u64,
        stop: CancellationToken,
    ) -> Result<Self, String> {
        let token = random_id()?;
        let url = format!("http://{address}/download/{token}");
        let qr = QrCode::encode_text(&url, QrCodeEcc::Medium).map_err(|error| error.to_string())?;
        let qr_rows = (0..qr.size())
            .map(|y| {
                (0..qr.size())
                    .map(|x| if qr.get_module(x, y) { '1' } else { '0' })
                    .collect()
            })
            .collect();
        let length = (selection.manifest.entries.len() == 1 && selection.manifest.file_count == 1)
            .then_some(selection.manifest.total_bytes);
        let name = if length.is_some() {
            selection.manifest.roots[0].clone()
        } else {
            "LAN transfer.zip".into()
        };
        let expires_at_ms = timestamp_ms(SystemTime::now() + LINK_LIFETIME).unwrap_or_default();
        Ok(Self {
            token,
            address,
            view: ShareView {
                revision,
                name,
                url,
                expires_at_ms,
                qr_rows,
            },
            stop,
            expires: Instant::now() + LINK_LIFETIME,
            selection,
            length,
            downloads: Arc::new(Semaphore::new(MAX_DOWNLOADS)),
        })
    }

    pub fn expired(&self) -> bool {
        Instant::now() >= self.expires
    }

    pub fn active_downloads(&self) -> bool {
        self.downloads.available_permits() < MAX_DOWNLOADS
    }

    pub async fn response(
        self: &Arc<Self>,
        service: &TransferService,
        peer: Ipv4Addr,
        connection: &DownloadConnection,
    ) -> Response<Body> {
        if self.expired() || self.stop.is_cancelled() {
            return http::text(
                StatusCode::NOT_FOUND,
                "This download link has expired or was stopped.",
            );
        }
        let Ok(permit) = self.downloads.clone().try_acquire_owned() else {
            return http::text(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many downloads are active.",
            );
        };
        let download = connection.start(
            service,
            self.view.name.clone(),
            peer,
            self.length,
            self.stop.clone(),
        );
        let input: Pin<Box<dyn Stream<Item = io::Result<Bytes>> + Send>> = if let Some(length) =
            self.length
        {
            let share = self.clone();
            let Ok(Ok(file)) = tokio::task::spawn_blocking(move || share.selection.open(0)).await
            else {
                download.fail_body("The selected file is unavailable or changed.");
                return http::text(
                    StatusCode::GONE,
                    "The sender's selected file is unavailable or changed.",
                );
            };
            Box::pin(ReaderStream::with_capacity(
                tokio::fs::File::from_std(file).take(length),
                BODY_CHUNK,
            ))
        } else {
            Box::pin(self.archive())
        };

        let stream = stream::unfold(
            (input, permit, download, false),
            |(mut input, permit, download, finished)| async move {
                if finished {
                    return None;
                }
                let Some(item) = input.next().await else {
                    download.finish_body();
                    return None;
                };
                match &item {
                    Ok(bytes) => download.write(bytes.len()),
                    Err(_) => download.fail_body("Could not read the selected files."),
                }
                let finished = item.is_err();
                Some((item, (input, permit, download, finished)))
            },
        );
        let mut response = Response::builder()
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::REFERRER_POLICY, "no-referrer")
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(
                header::CONTENT_TYPE,
                if self.length.is_some() {
                    "application/octet-stream"
                } else {
                    "application/zip"
                },
            )
            .header(header::CONTENT_DISPOSITION, attachment(&self.view.name));
        if let Some(length) = self.length {
            response = response.header(header::CONTENT_LENGTH, length);
        }
        response
            .body(http::stream_body(stream))
            .expect("valid download response")
    }

    fn archive(self: &Arc<Self>) -> impl Stream<Item = io::Result<Bytes>> + Send + 'static {
        let (sender, receiver) = mpsc::channel(4);
        let share = self.clone();
        tokio::task::spawn_blocking(move || {
            let mut output = BufWriter::with_capacity(BODY_CHUNK, ChannelWriter(sender.clone()));
            if let Err(error) = share.write_zip(&mut output).and_then(|()| output.flush()) {
                let _ = sender.blocking_send(Err(error));
            }
        });
        stream::unfold(receiver, |mut receiver| async {
            receiver.recv().await.map(|item| (item, receiver))
        })
    }

    fn write_zip(&self, output: &mut impl Write) -> io::Result<()> {
        let mut zip = ZipWriter::new_stream(output);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for (index, entry) in self.selection.manifest.entries.iter().enumerate() {
            if self.stop.is_cancelled() {
                return Err(io::Error::new(
                    io::ErrorKind::Interrupted,
                    "Sharing stopped",
                ));
            }
            if let Some(length) = entry.size() {
                let file = self.selection.open(index).map_err(io::Error::other)?;
                zip.start_file(entry.path(), options.large_file(length >= u32::MAX as u64))?;
                let copied = io::copy(&mut file.take(length), &mut zip)?;
                if copied != length {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "A selected file changed",
                    ));
                }
            } else {
                zip.add_directory(entry.path(), options)?;
            }
        }
        zip.finish()?;
        Ok(())
    }
}

struct ChannelWriter(mpsc::Sender<io::Result<Bytes>>);

impl Write for ChannelWriter {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        let chunk = &buffer[..buffer.len().min(BODY_CHUNK)];
        self.0
            .blocking_send(Ok(Bytes::copy_from_slice(chunk)))
            .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "Download closed"))?;
        Ok(chunk.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn attachment(name: &str) -> String {
    let mut header = String::from("attachment; filename*=UTF-8''");
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.') {
            header.push(char::from(byte));
        } else {
            let _ = write!(header, "%{byte:02X}");
        }
    }
    header
}
