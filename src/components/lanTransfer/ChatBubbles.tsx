import { AlertCircle, Check, Clock3, File, FileChartColumn, Files, Folder, FolderOpen, RotateCw } from 'lucide-react';
import { useEffect, useEffectEvent, useState, type MouseEvent, type ReactNode } from 'react';
import type { LanChatEntry, LanContact, LanTransfer, TransferPhase } from '../../models/lanTransfer';
import { isDocumentPath } from '../../models/sessionSource';
import {
  acceptLanTransfer, cancelLanTransfer, chooseTransferDestination, openLanTransfer, retryLanMessage, retryLanTransfer,
} from '../../services/lanTransfer';
import { openContextMenu } from '../../services/contextMenu';
import { openDocumentPath } from '../../services/openDocument';
import { useSessionStore } from '../../store/useSessionStore';
import Button from '../ui/Button';
import { clockTime, copyTransferText, fileCount, rootSummary, transferSize, useTransferAction } from './lanTransferUi';

type MessageEntry = Extract<LanChatEntry, { kind: 'message'; }>;
type TransferEntry = Extract<LanChatEntry, { kind: 'transfer'; }>;

function Row({ outgoing, children }: { outgoing: boolean; children: ReactNode; }) {
  return <li className={`flex ${outgoing ? 'justify-end' : 'justify-start'}`}>{children}</li>;
}

export function MessageBubble({ contact, entry }: { contact: LanContact; entry: MessageEntry; }) {
  const outgoing = entry.direction === 'outgoing';
  const retry = useTransferAction();
  const copyMenu = (event: MouseEvent<HTMLDivElement>) => {
    const selection = window.getSelection()?.toString();
    const text = selection && event.currentTarget.contains(window.getSelection()?.anchorNode ?? null) ? selection : entry.text;
    openContextMenu(event, event.currentTarget, [
      { id: 'copy', label: selection && text === selection ? 'Copy selection' : 'Copy message', action: () => copyTransferText(text, 'Copied') },
    ]);
  };

  return <Row outgoing={outgoing}>
    <div className="flex max-w-[min(36rem,85%)] flex-col gap-1">
      <div onContextMenu={copyMenu}
        className={`select-text whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${outgoing
          ? `rounded-br-md ${entry.delivery === 'failed' ? 'bg-red-950/50 text-red-100 ring-1 ring-red-800/70' : 'bg-cyan-900/70 text-cyan-50'}`
          : 'rounded-bl-md bg-slate-800 text-slate-100'}`}>
        {entry.text}
      </div>
      <div className={`flex items-center gap-1.5 px-1 text-2xs text-slate-500 ${outgoing ? 'justify-end' : ''}`}>
        <time dateTime={new Date(entry.atMs).toISOString()}>{clockTime(entry.atMs)}</time>
        {entry.delivery === 'sending' && <span className="inline-flex items-center gap-1"><Clock3 size={11} />Sending</span>}
        {entry.delivery === 'delivered' && <span className="inline-flex items-center gap-0.5 text-slate-400" aria-label="Delivered"><Check size={12} /></span>}
        {entry.delivery === 'failed' && <>
          <span className="inline-flex min-w-0 items-center gap-1 text-red-300" title={entry.error ?? undefined}><AlertCircle size={12} />Not delivered</span>
          <button type="button" disabled={retry.busy} className="inline-flex items-center gap-1 rounded px-1 text-cyan-300 hover:bg-slate-800 hover:text-cyan-200 disabled:opacity-60"
            onClick={() => { void retry.run(() => retryLanMessage(contact.id, entry.id)); }}><RotateCw size={11} />Retry</button>
        </>}
      </div>
      {entry.delivery === 'failed' && entry.error && <p className="px-1 text-right text-2xs text-red-300/80">{entry.error}</p>}
    </div>
  </Row>;
}

function TransferRate({ bytes, visible }: { bytes: number; visible: boolean; }) {
  const readBytes = useEffectEvent(() => bytes);
  const [rate, setRate] = useState<number | null>(null);

  useEffect(() => {
    let previousBytes = readBytes();
    let previousTime = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const transferredBytes = readBytes();
      const elapsedSeconds = (now - previousTime) / 1000;
      if (elapsedSeconds <= 0) return;
      setRate(Math.max(0, Math.round((transferredBytes - previousBytes) / elapsedSeconds)));
      previousBytes = transferredBytes;
      previousTime = now;
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return visible && rate !== null ? <span>{transferSize(rate)}/s</span> : null;
}

type Tone = 'active' | 'complete' | 'warning' | 'idle';
const chipTone: Record<Tone, string> = {
  active: 'bg-cyan-950/70 text-cyan-300',
  complete: 'bg-emerald-950/70 text-emerald-300',
  warning: 'bg-amber-950/70 text-amber-300',
  idle: 'bg-slate-800 text-slate-400',
};

type ShownPhase = TransferPhase | 'interrupted';

function stateLabel(phase: ShownPhase, incoming: boolean, saving: boolean, contact: LanContact): [string, Tone] {
  switch (phase) {
    case 'connecting': return ['Connecting', 'active'];
    case 'pending': return [incoming ? 'Waiting for you' : `Waiting for ${contact.name}`, 'active'];
    case 'running':
      if (saving) return [incoming ? 'Saving' : 'Waiting for save confirmation', 'active'];
      return [incoming ? 'Receiving' : 'Sending', 'active'];
    case 'complete': return [incoming ? 'Received' : 'Sent', 'complete'];
    case 'failed': return ['Failed', 'warning'];
    case 'rejected': return ['Declined', 'idle'];
    case 'cancelled': return ['Cancelled', 'idle'];
    case 'expired': return ['Expired', 'idle'];
    case 'interrupted': return ['Interrupted', 'warning'];
  }
}

function fileName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

interface TransferBubbleProps {
  contact: LanContact;
  entry: TransferEntry;
  live: LanTransfer | undefined;
  /** Shows a received log or archive after it opens; the host decides where. */
  onOpenSession?: (sessionId: string) => void;
}

/** A file transfer in the conversation, using live progress while this run still owns the job. */
export function TransferBubble({ contact, entry, live, onOpenSession }: TransferBubbleProps) {
  const { busy, run } = useTransferAction();
  const parsers = useSessionStore(state => state.parserDescriptors);
  const incoming = entry.direction === 'incoming';
  const phase: ShownPhase = live?.phase ?? entry.phase ?? 'interrupted';
  const bytes = live?.bytes ?? entry.bytes;
  const filesDone = live?.filesDone ?? entry.filesDone;
  const destination = live?.destination ?? entry.destination;
  const error = live?.error ?? entry.error;
  const running = phase === 'running';
  const saving = running && live?.progress === 'saving';
  const progressKnown = live?.progress === 'transferring' || filesDone > 0;
  const finalBytesPending = running && bytes === entry.totalBytes && filesDone < entry.fileCount;
  const indeterminate = running && (!progressKnown || finalBytesPending);
  const [label, tone] = stateLabel(phase, incoming, saving, contact);
  const active = phase === 'connecting' || phase === 'pending' || running;
  const percent = indeterminate ? undefined : entry.totalBytes > 0 ? Math.min(100, bytes / entry.totalBytes * 100) : (filesDone >= entry.fileCount ? 100 : 0);
  const RootIcon = entry.rootCount > 1 ? Files : entry.fileCount === 1 ? File : Folder;
  const title = rootSummary(entry.roots, entry.rootCount);
  const documents = incoming && phase === 'complete'
    ? (live?.saved ?? entry.saved).filter(path => isDocumentPath(path, parsers))
    : [];

  const openDocument = (path: string) => run(async () => {
    const result = await openDocumentPath(path);
    onOpenSession?.(result.sessionId);
  });
  const chooseDocument = (event: MouseEvent<HTMLElement>) => openContextMenu(event, event.currentTarget,
    documents.map(path => ({ id: path, label: fileName(path), action: () => openDocument(path) })));

  const accept = (destinationPath: string | null) => run(() => acceptLanTransfer(contact.id, entry.id, destinationPath));
  const saveTo = () => run(async () => {
    const folder = await chooseTransferDestination();
    if (folder) await acceptLanTransfer(contact.id, entry.id, folder);
  });

  return <Row outgoing={!incoming}>
    <div className="flex w-[min(24rem,85%)] flex-col gap-1">
      <article aria-label={`${incoming ? 'Files from' : 'Files to'} ${contact.name}: ${title}`}
        className={`space-y-2.5 rounded-2xl border bg-slate-900 p-3 ${incoming ? 'rounded-bl-md' : 'rounded-br-md'} ${phase === 'pending' && incoming ? 'border-cyan-700/70' : 'border-slate-700/80'}`}>
        <div className="flex items-start gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-slate-800 text-slate-300"><RootIcon size={17} /></span>
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-medium text-slate-100" title={entry.roots.join('\n')}>{title}</p>
            <p className="mt-0.5 text-xs tabular-nums text-slate-500">{fileCount(entry.fileCount)} · {transferSize(entry.totalBytes)}</p>
          </div>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-2xs font-medium ${chipTone[tone]}`}>{label}</span>
        </div>
        {running && live?.currentFile && <p className="truncate text-xs text-slate-400" title={live.currentFile}>{live.currentFile}</p>}
        {(running || (active && filesDone > 0)) && <div className="space-y-1">
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-800" role="progressbar" aria-label={`Transfer with ${contact.name}`} aria-valuenow={percent}>
            <div className={percent === undefined ? 'lan-progress-pulse h-full rounded-full bg-cyan-500' : 'h-full rounded-full bg-cyan-500 transition-[width]'} style={percent === undefined ? undefined : { width: `${percent}%` }} />
          </div>
          <div className="flex flex-wrap justify-between gap-x-2 text-xs tabular-nums text-slate-500">
            <span>{transferSize(bytes)} / {transferSize(entry.totalBytes)}</span>
            <span className="inline-flex gap-x-3">
              {running && <TransferRate bytes={bytes} visible={progressKnown && !saving} />}
              <span>{filesDone} of {fileCount(entry.fileCount)}</span>
            </span>
          </div>
        </div>}
        {incoming && phase === 'complete' && destination && <p className="select-text truncate text-xs text-slate-500" title={destination}>{destination}</p>}
        {phase === 'interrupted' && <p className="text-xs text-amber-300/90">UAV GCS closed before this transfer finished.</p>}
        {error && phase !== 'complete' && <p className="break-words text-xs text-amber-300">{error}</p>}
        <div className="flex flex-wrap justify-end gap-1.5 empty:hidden">
          {incoming && phase === 'pending' && <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void run(() => cancelLanTransfer(entry.id, 'incoming')); }}>Decline</Button>
            <Button size="sm" disabled={busy} onClick={() => { void saveTo(); }}>Save to…</Button>
            <Button size="sm" variant="primary" disabled={busy || !contact.receiveDir} title={contact.receiveDir ?? undefined} onClick={() => { void accept(null); }}>Accept</Button>
          </>}
          {active && !(incoming && phase === 'pending') && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void run(() => cancelLanTransfer(entry.id, entry.direction)); }}>Cancel</Button>}
          {!active && live?.retry && <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void run(() => cancelLanTransfer(entry.id, entry.direction)); }}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={busy} icon={<RotateCw size={13} />} onClick={() => { void run(() => retryLanTransfer(entry.id)); }}>Retry</Button>
          </>}
          {incoming && phase === 'complete' && destination && <Button size="sm" disabled={busy} icon={<FolderOpen size={14} />} onClick={() => { void run(() => openLanTransfer(contact.id, entry.id)); }}>Open folder</Button>}
          {documents.length > 0 && <Button size="sm" variant="primary" disabled={busy} icon={<FileChartColumn size={14} />}
            title={documents.length === 1 ? documents[0] : undefined} aria-haspopup={documents.length > 1 ? 'menu' : undefined}
            onClick={event => { if (documents.length === 1) void openDocument(documents[0]); else chooseDocument(event); }}>
            {documents.length === 1 ? 'Open in UAV GCS' : 'Open in UAV GCS…'}
          </Button>}
          {!incoming && !active && <Button size="sm" variant="ghost" disabled={busy} icon={<FolderOpen size={14} />} onClick={() => { void run(() => openLanTransfer(contact.id, entry.id)); }}>Show in folder</Button>}
        </div>
      </article>
      <time className={`px-1 text-2xs text-slate-500 ${incoming ? '' : 'text-right'}`} dateTime={new Date(entry.atMs).toISOString()}>{clockTime(entry.atMs)}</time>
    </div>
  </Row>;
}
