import { ChevronDown, QrCode, Smartphone } from 'lucide-react';
import { lanAddress, type LanBrowserDownload, type LanTransferStatus } from '../../models/lanTransfer';
import { renewLanShare, setLanAddress, stopLanShare } from '../../services/lanTransfer';
import { useLanTransferStore } from '../../store/useLanTransferStore';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { transferSize } from './lanTransferUi';
import SelectedSources from './SelectedSources';
import ShareDownload from './ShareDownload';

const browserPhase: Record<LanBrowserDownload['phase'], string> = {
  sending: 'Downloading', sent: 'Sent', interrupted: 'Interrupted', cancelled: 'Cancelled', failed: 'Failed',
};

function BrowserDownloads({ downloads }: { downloads: LanBrowserDownload[]; }) {
  if (downloads.length === 0) return null;
  return <section aria-label="Browser downloads" className="lan-surface">
    <h3 className="border-b border-slate-800 px-4 py-2.5 text-xs font-semibold text-slate-300">Downloads</h3>
    <ul className="plot-scrollbar max-h-48 divide-y divide-slate-800 overflow-y-auto">
      {downloads.map(job => {
        const percent = job.totalBytes ? Math.min(100, job.bytes / job.totalBytes * 100) : undefined;
        return <li key={job.id} className="space-y-1.5 px-4 py-2.5">
          <div className="flex items-center gap-2 text-xs">
            <Smartphone size={14} className="shrink-0 text-slate-500" />
            <span className="min-w-0 flex-1 truncate text-slate-200">{job.name}</span>
            <span className="shrink-0 font-mono text-slate-500">{job.address}</span>
            <span className={`shrink-0 ${job.phase === 'sent' ? 'text-emerald-300' : job.phase === 'sending' ? 'text-cyan-300' : 'text-amber-300'}`}>{browserPhase[job.phase]}</span>
          </div>
          {job.phase === 'sending' && <div className="h-1 overflow-hidden rounded-full bg-slate-800" role="progressbar" aria-label={`Downloading ${job.name}`} aria-valuenow={percent}>
            <div className={percent === undefined ? 'lan-progress-pulse h-full bg-cyan-500' : 'h-full bg-cyan-500'} style={percent === undefined ? undefined : { width: `${percent}%` }} />
          </div>}
          <p className="text-2xs tabular-nums text-slate-500">{transferSize(job.bytes)}{job.totalBytes !== null && ` / ${transferSize(job.totalBytes)}`}{job.error && ` · ${job.error}`}</p>
        </li>;
      })}
    </ul>
  </section>;
}

/** Shares selected files with phones or computers without UAV GCS through a temporary HTTP link. */
export default function BrowserShareDialog({ status, onClose }: { status: LanTransferStatus; onClose: () => void; }) {
  const sources = useLanTransferStore(state => state.sources);
  const preferredIp = useLanTransferStore(state => state.preferredIp);
  const request = useLanTransferStore(state => state.shareRequest);
  const address = lanAddress(status, preferredIp);
  const link = status.share && (!request || status.share.revision === request.revision) ? status.share : null;
  const pending = request?.pending || (request && !request.error && request.revision > status.shareRevision);
  const downloading = status.browserDownloads.some(job => job.phase === 'sending');
  const canStop = downloading || (pending && address && sources.length > 0 && !request?.stopped);

  let emptyMessage = 'Add files or folders to create a download link.';
  if (!address) emptyMessage = 'Connect to a local network to create a link.';
  else if (pending && request?.stopped) emptyMessage = 'Stopping sharing…';
  else if (pending && sources.length) emptyMessage = 'Preparing the download link…';
  else if (request?.stopped && sources.length) emptyMessage = 'Sharing stopped.';
  else if (sources.length) emptyMessage = 'Create a new link for these files.';

  return <Modal open title="Browser download link" onClose={onClose} widthClassName="w-[720px]"
    description="Phones and computers without UAV GCS can download the selected files from a browser on this network. Links expire after 15 minutes.">
    <div className="space-y-4 p-5">
      <SelectedSources />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-100"><QrCode size={15} className="text-slate-400" />Link</h3>
        {status.interfaces.length > 1 ? <label className="flex items-center gap-2 text-xs text-slate-400">
          Network address
          <span className="relative">
            <select className="appearance-none rounded-md border border-slate-700 bg-slate-950 py-1.5 pl-2 pr-7 font-mono text-xs text-slate-200" value={address ?? ''} onChange={event => setLanAddress(event.target.value)}>
              {status.interfaces.map(item => <option key={item.ip} value={item.ip}>{item.ip}</option>)}
            </select>
            <ChevronDown size={13} className="pointer-events-none absolute right-2 top-2 text-slate-500" />
          </span>
        </label> : <span className="font-mono text-xs text-slate-500">{address ?? 'No LAN address'}</span>}
      </div>
      {request?.error && <p role="alert" className="break-words rounded-lg border border-red-800 bg-red-950/25 px-3 py-2 text-xs text-red-300">{request.error}</p>}
      {link ? <ShareDownload key={link.url} share={link} busy={Boolean(pending)} onStop={stopLanShare} onRenew={renewLanShare} />
        : <div className="flex min-h-20 flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 px-4 py-3">
          <p role="status" className="text-xs text-slate-400">{emptyMessage}</p>
          <div className="flex gap-1.5">
            {address && sources.length > 0 && !pending && <Button size="sm" onClick={renewLanShare}>New link</Button>}
            {canStop && <Button size="sm" variant="ghost" disabled={Boolean(pending && request?.stopped)} onClick={stopLanShare}>Stop sharing</Button>}
          </div>
        </div>}
      <BrowserDownloads downloads={status.browserDownloads} />
    </div>
  </Modal>;
}
