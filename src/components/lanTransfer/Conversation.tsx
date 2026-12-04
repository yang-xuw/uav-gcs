import { isTauri } from '@tauri-apps/api/core';
import { ArrowLeft, File, Folder, FolderOpen, FolderPlus, Info, Paperclip, Plus, SendHorizontal, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { LanChatEntry, LanContact, LanSource, LanTransfer } from '../../models/lanTransfer';
import {
  attachLanPaths, chooseLanAttachments, markLanRead, openLanFolder, sendLanFiles, sendLanMessage, setLanAttachments,
  setLanAutoReceive, setLanDraft, syncLanHistory,
} from '../../services/lanTransfer';
import { useLanTransferStore } from '../../store/useLanTransferStore';
import { showToast } from '../../store/useToastStore';
import Button from '../ui/Button';
import { MessageBubble, TransferBubble } from './ChatBubbles';
import ContactAvatar from './ContactAvatar';
import ContactDetailsDialog from './ContactDetailsDialog';
import LanSwitch from './LanSwitch';
import { dayLabel, sameDay, transferSize, useTransferAction } from './lanTransferUi';

const NO_ATTACHMENTS: LanSource[] = [];
const PAGE = 200;
const MAX_INPUT_HEIGHT = 160;

function ConversationHeader({ contact, onBack }: { contact: LanContact; onBack: () => void; }) {
  const [details, setDetails] = useState(false);
  const settings = useTransferAction();
  const folder = useTransferAction();
  const presence = contact.online ? 'Online' : 'Offline';
  const address = contact.addresses[0];

  return <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-slate-800 bg-slate-900 px-3">
    <Button size="sm" variant="ghost" className="lan-back !w-8 !px-0" aria-label="Back to conversations" icon={<ArrowLeft size={16} />} onClick={onBack} />
    <ContactAvatar contact={contact} />
    <div className="min-w-0 flex-1">
      <h2 className="truncate text-sm font-semibold text-slate-100" title={contact.deviceName}>{contact.name}</h2>
      <p className="truncate text-xs text-slate-500">
        <span className={contact.online ? 'text-emerald-400' : undefined}>{presence}</span>
        {address && <span className="font-mono"> · {address}</span>}
        {!contact.chat && <span className="text-amber-300/90"> · Files only</span>}
      </p>
    </div>
    <label className="flex shrink-0 items-center gap-2 text-xs text-slate-400" title="Save files from this computer to its received folder without asking">
      <span className="lan-wide-only">Auto-receive</span>
      <LanSwitch checked={contact.autoReceive} label="Automatically receive files" disabled={settings.busy}
        onChange={enabled => { void settings.run(() => setLanAutoReceive(contact.id, enabled)); }} />
    </label>
    <Button size="sm" variant="ghost" className="!w-8 !px-0" aria-label="Open received files" title={contact.receiveDir ?? undefined} disabled={folder.busy || !contact.saved}
      icon={<FolderOpen size={16} />} onClick={() => { void folder.run(() => openLanFolder(contact.id)); }} />
    <Button size="sm" variant="ghost" className="!w-8 !px-0" aria-label="Conversation details" icon={<Info size={16} />} onClick={() => setDetails(true)} />
    {details && <ContactDetailsDialog contact={contact} onClose={() => setDetails(false)} />}
  </header>;
}

interface MessageListProps {
  contact: LanContact;
  entries: LanChatEntry[];
  transfers: LanTransfer[];
  onOpenSession?: (sessionId: string) => void;
}

function MessageList({ contact, entries, transfers, onOpenSession }: MessageListProps) {
  const [limit, setLimit] = useState(PAGE);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const previousCount = useRef(entries.length);
  const restoreFrom = useRef<number | null>(null);
  const shown = entries.slice(Math.max(0, entries.length - limit));
  const hidden = entries.length - shown.length;

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    if (restoreFrom.current !== null) {
      element.scrollTop += element.scrollHeight - restoreFrom.current;
      restoreFrom.current = null;
      return;
    }
    const added = entries.length > previousCount.current;
    previousCount.current = entries.length;
    if (added && entries.at(-1)?.direction === 'outgoing') pinned.current = true;
    if (pinned.current) element.scrollTop = element.scrollHeight;
  }, [entries, transfers, limit]);

  if (entries.length === 0) {
    return <div className="grid flex-1 place-items-center p-6 text-center">
      <div className="max-w-xs space-y-1.5">
        <p className="text-sm text-slate-300">No messages yet</p>
        <p className="text-xs text-slate-500">{contact.chat
          ? `Send a message, or attach files and folders for ${contact.name}.`
          : `${contact.name} runs an older UAV GCS. You can send it files and folders.`}</p>
      </div>
    </div>;
  }

  return <div ref={scroller} className="plot-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-3"
    onScroll={event => {
      const element = event.currentTarget;
      pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    }}>
    {hidden > 0 && <div className="mb-3 flex justify-center">
      <Button size="sm" variant="ghost" onClick={() => {
        restoreFrom.current = scroller.current?.scrollHeight ?? null;
        setLimit(value => value + PAGE);
      }}>Show earlier ({hidden})</Button>
    </div>}
    <ol aria-label={`Conversation with ${contact.name}`} className="space-y-2.5">
      {shown.map((entry, index) => {
        const previous = shown[index - 1];
        const separator = !previous || !sameDay(previous.atMs, entry.atMs);
        const bubble = entry.kind === 'message'
          ? <MessageBubble key={`m:${entry.id}`} contact={contact} entry={entry} />
          : <TransferBubble key={`t:${entry.id}`} contact={contact} entry={entry} onOpenSession={onOpenSession}
            live={transfers.find(job => job.id === entry.id && job.direction === entry.direction)} />;
        return separator ? [
          <li key={`d:${entry.kind}:${entry.id}`} role="separator" className="flex items-center gap-3 py-1.5 text-2xs font-medium text-slate-500">
            <span className="h-px flex-1 bg-slate-800" />{dayLabel(entry.atMs)}<span className="h-px flex-1 bg-slate-800" />
          </li>,
          bubble,
        ] : bubble;
      })}
    </ol>
  </div>;
}

function Attachments({ contactId, sources }: { contactId: string; sources: LanSource[]; }) {
  return <ul aria-label="Attachments" className="plot-scrollbar flex max-h-28 flex-wrap gap-1.5 overflow-y-auto px-1 pb-1.5">
    {sources.map(source => {
      const Icon = source.directory ? Folder : File;
      return <li key={source.path} title={source.path}
        className="flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 py-1 pl-2 pr-1 text-xs text-slate-200">
        <Icon size={13} className="shrink-0 text-slate-400" />
        <span className="truncate">{source.name}</span>
        <span className="shrink-0 tabular-nums text-slate-500">{source.bytes === null ? 'Folder' : transferSize(source.bytes)}</span>
        <button type="button" aria-label={`Remove ${source.name}`} className="grid h-5 w-5 shrink-0 place-items-center rounded text-slate-500 hover:bg-slate-800 hover:text-slate-200"
          onClick={() => setLanAttachments(contactId, sources.filter(item => item.path !== source.path))}><X size={12} /></button>
      </li>;
    })}
  </ul>;
}

function Composer({ contact }: { contact: LanContact; }) {
  const draft = useLanTransferStore(state => state.drafts[contact.id] ?? '');
  const attachments = useLanTransferStore(state => state.attachments[contact.id] ?? NO_ATTACHMENTS);
  const files = useTransferAction();
  const input = useRef<HTMLTextAreaElement>(null);
  const canWrite = contact.chat;
  const hasText = canWrite && draft.trim().length > 0;
  const canSend = hasText || attachments.length > 0;

  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, MAX_INPUT_HEIGHT)}px`;
  }, [draft]);

  useEffect(() => {
    if (canWrite) input.current?.focus();
  }, [contact.id, canWrite]);

  // Text and attachments leave the composer at once; each comes back if it cannot be queued.
  const submit = async () => {
    if (!canSend) return;
    const text = hasText ? draft : '';
    const sources = attachments;
    if (text) setLanDraft(contact.id, '');
    if (sources.length > 0) setLanAttachments(contact.id, []);
    if (text) {
      try {
        await sendLanMessage(contact.id, text);
      } catch (error) {
        if (!useLanTransferStore.getState().drafts[contact.id]) setLanDraft(contact.id, text);
        showToast({ tone: 'error', title: 'Message not sent', message: String(error) });
      }
    }
    if (sources.length > 0) {
      try {
        await sendLanFiles(contact.id, sources.map(source => source.path));
      } catch (error) {
        if (!useLanTransferStore.getState().attachments[contact.id]?.length) setLanAttachments(contact.id, sources);
        showToast({ tone: 'error', title: 'Files not sent', message: String(error) });
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void submit();
  };

  return <form className="shrink-0 border-t border-slate-800 bg-slate-900 p-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <div className="rounded-xl border border-slate-700 bg-slate-950 p-1.5 focus-within:border-cyan-600">
      {attachments.length > 0 && <Attachments contactId={contact.id} sources={attachments} />}
      <div className="flex items-end gap-1.5">
        <Button size="sm" variant="ghost" className="!w-8 !px-0" aria-label="Attach files" title="Attach files"
          disabled={files.busy} icon={<Paperclip size={16} />}
          onClick={() => { void files.run(() => chooseLanAttachments(contact.id, false)); }} />
        <Button size="sm" variant="ghost" className="!w-8 !px-0" aria-label="Attach folders" title="Attach folders"
          disabled={files.busy} icon={<FolderPlus size={16} />}
          onClick={() => { void files.run(() => chooseLanAttachments(contact.id, true)); }} />
        <textarea ref={input} rows={1} value={draft} disabled={!canWrite} aria-label={`Message ${contact.name}`}
          placeholder={canWrite ? `Message ${contact.name}` : 'Messages are not supported. Attach files to send them.'}
          className="plot-scrollbar min-h-8 flex-1 resize-none bg-transparent px-1.5 py-1.5 text-sm leading-5 text-slate-100 placeholder:text-slate-600 focus:outline-none disabled:cursor-not-allowed"
          onChange={event => setLanDraft(contact.id, event.target.value)} onKeyDown={onKeyDown} />
        <Button type="submit" size="sm" variant="primary" className="!w-8 !px-0" aria-label="Send" disabled={!canSend} icon={<SendHorizontal size={15} />} />
      </div>
    </div>
    <p className="lan-wide-only mt-1.5 px-1 text-2xs text-slate-600">
      {canWrite ? 'Enter to send · Shift+Enter for a new line · Drop files or folders to attach them' : 'Drop files or folders to attach them'}
    </p>
  </form>;
}

/** Attaches files dropped onto the conversation. The native window owns file drops, so positions are checked here. */
function useFileDrop(target: RefObject<HTMLElement | null>, contactId: string): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!isTauri()) return undefined;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const inside = (position: { x: number; y: number; }) => {
      const rect = target.current?.getBoundingClientRect();
      if (!rect) return false;
      const x = position.x / window.devicePixelRatio;
      const y = position.y / window.devicePixelRatio;
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };
    void import('@tauri-apps/api/webview').then(({ getCurrentWebview }) => getCurrentWebview().onDragDropEvent(event => {
      const payload = event.payload;
      if (payload.type === 'leave') {
        setOver(false);
        return;
      }
      const hit = inside(payload.position);
      if (payload.type === 'drop') {
        setOver(false);
        if (hit && payload.paths.length > 0) {
          void attachLanPaths(contactId, payload.paths).catch(error => showToast({ tone: 'error', title: 'Could not attach', message: String(error) }));
        }
        return;
      }
      setOver(hit);
    })).then(cleanup => {
      if (disposed) cleanup();
      else unlisten = cleanup;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [contactId, target]);
  return over;
}

interface Props {
  contact: LanContact;
  /** False while another workspace hides the panel: new activity then stays unread. */
  active: boolean;
  transfers: LanTransfer[];
  onBack: () => void;
  onOpenSession?: (sessionId: string) => void;
}

export default function Conversation({ contact, active, transfers, onBack, onOpenSession }: Props) {
  const history = useLanTransferStore(state => state.histories[contact.id]);
  const section = useRef<HTMLElement>(null);
  const dropping = useFileDrop(section, contact.id);

  useEffect(() => {
    syncLanHistory(contact.id);
  }, [contact.id, contact.revision]);

  useEffect(() => {
    if (!active || contact.unread === 0) return undefined;
    const mark = () => {
      if (document.visibilityState !== 'hidden' && document.hasFocus()) markLanRead(contact.id);
    };
    mark();
    window.addEventListener('focus', mark);
    return () => window.removeEventListener('focus', mark);
  }, [active, contact.id, contact.unread]);

  return <section ref={section} aria-label={contact.name} className="lan-conversation relative flex min-h-0 min-w-0 flex-col bg-slate-950">
    <ConversationHeader contact={contact} onBack={onBack} />
    {history?.error && <p role="alert" className="border-b border-red-900/60 bg-red-950/30 px-4 py-2 text-xs text-red-300">{history.error}</p>}
    {history ? <MessageList contact={contact} entries={history.entries} transfers={transfers} onOpenSession={onOpenSession} />
      : <p role="status" className="grid flex-1 place-items-center text-xs text-slate-500">Loading conversation…</p>}
    <Composer contact={contact} />
    {dropping && <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-xl border-2 border-dashed border-cyan-500/80 bg-slate-950/80">
      <p className="flex items-center gap-2 text-sm font-medium text-cyan-200"><Plus size={18} />Attach to the message for {contact.name}</p>
    </div>}
  </section>;
}
