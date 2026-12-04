import { Copy, QrCode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LanShare } from '../../models/lanTransfer';
import Button from '../ui/Button';
import { copyTransferText, useTransferAction } from './lanTransferUi';

function DownloadCode({ rows }: { rows: string[]; }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const border = 4;
  const scale = 4;
  const size = (rows.length + 2 * border) * scale;
  const bitmap = rows.join('\n');
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, size, size);
    context.fillStyle = '#000000';
    bitmap.split('\n').forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) {
        if (row[x] === '1') context.fillRect((x + border) * scale, (y + border) * scale, scale, scale);
      }
    });
  }, [bitmap, size]);
  return <canvas ref={canvas} width={size} height={size} className="h-auto w-36 max-w-full rounded-md [image-rendering:pixelated]" role="img" aria-label="QR code for the download link" />;
}

interface Props {
  share: LanShare;
  busy: boolean;
  onStop: () => void;
  onRenew: () => void;
}

export default function ShareDownload({ share, busy, onStop, onRenew }: Props) {
  const [expired, setExpired] = useState(() => share.expiresAtMs <= Date.now());
  const copy = useTransferAction();
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, share.expiresAtMs - Date.now()));
    return () => window.clearTimeout(timer);
  }, [share.expiresAtMs]);
  const expiresAt = new Date(share.expiresAtMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return <section aria-label="Browser download link" className="lan-share-ready rounded-xl border border-cyan-800/65 bg-cyan-950/25 p-3.5">
    {!expired && <DownloadCode rows={share.qrRows} />}
    <div className="min-w-0">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-100"><QrCode size={15} className="text-cyan-400" />{expired ? 'Download link expired' : 'Scan to download'}</h3>
      <p className="mt-1.5 break-words text-xs text-slate-300">{share.name}</p>
      {!expired && <p className="mt-1 text-xs text-slate-400">Expires at {expiresAt}</p>}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {expired
          ? <Button size="sm" disabled={busy} onClick={onRenew}>New link</Button>
          : <Button size="sm" disabled={copy.busy} icon={<Copy size={13} />} onClick={() => { void copy.run(() => copyTransferText(share.url, 'Download link copied')); }}>Copy link</Button>}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onStop}>Stop sharing</Button>
      </div>
      {!expired && <input aria-label="Download link" className="mt-2 w-full truncate bg-transparent text-xs text-slate-500" readOnly value={share.url} onFocus={event => event.currentTarget.select()} />}
    </div>
  </section>;
}
