import { Copy, FolderOpen, Paperclip, Plus, QrCode, Search, X } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { lanAddress, sortContacts, type LanContact, type LanTransferStatus } from '../../models/lanTransfer';
import { addLanContact, openLanFolder, setLanReceiving } from '../../services/lanTransfer';
import { useLanTransferStore } from '../../store/useLanTransferStore';
import Button from '../ui/Button';
import ContactAvatar from './ContactAvatar';
import LanSwitch from './LanSwitch';
import { control, copyTransferText, listTime, useTransferAction, validAddress } from './lanTransferUi';

function ThisComputer({ status }: { status: LanTransferStatus; }) {
  const preferredIp = useLanTransferStore(state => state.preferredIp);
  const ip = lanAddress(status, preferredIp);
  const address = ip && status.port ? `${ip}:${status.port}` : null;
  const listener = useTransferAction();
  const clipboard = useTransferAction();
  const listening = status.receiving && Boolean(status.port);
  const label = listening ? 'Receiving' : status.receiving ? 'Starting…' : 'Paused';

  return <section aria-label="This computer" className="space-y-2 border-b border-slate-800 p-3">
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-2xs font-medium uppercase tracking-wide text-slate-500">This computer</p>
        <p className="truncate text-sm font-semibold text-slate-100" title={status.name}>{status.name}</p>
      </div>
      <label className="flex shrink-0 items-center gap-2 text-xs text-slate-400">
        <span className={listening ? 'text-emerald-400' : undefined}>{label}</span>
        <LanSwitch checked={status.receiving} label="Receive messages and files" disabled={listener.busy}
          onChange={enabled => { void listener.run(() => setLanReceiving(enabled)); }} />
      </label>
    </div>
    {address ? <button type="button" disabled={clipboard.busy} aria-label={`Copy this computer's address ${address}`}
      className="flex w-full items-center justify-between gap-2 rounded-md bg-slate-950/70 px-2 py-1 text-left font-mono text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-200"
      onClick={() => { void clipboard.run(() => copyTransferText(address, 'Address copied')); }}>
      <span className="truncate">{address}</span><Copy size={12} className="shrink-0" />
    </button> : <p className="text-xs text-slate-500">{status.receiving ? 'Waiting for a local network…' : 'Other computers cannot reach this one while paused.'}</p>}
  </section>;
}

function AddComputer({ onAdded, onClose }: { onAdded: (id: string) => void; onClose: () => void; }) {
  const [address, setAddress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!validAddress(address)) {
      setError('Enter an IPv4 address and port, such as 192.168.1.20:41200.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onAdded(await addLanContact(address.trim()));
    } catch (failure) {
      setError(String(failure));
    } finally {
      setBusy(false);
    }
  };

  return <form className="space-y-1.5 border-b border-slate-800 px-3 pb-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
    <label htmlFor="lan-add-address" className="text-xs text-slate-400">Computer address</label>
    <div className="flex gap-1.5">
      <input id="lan-add-address" autoFocus className={`${control} !h-8 font-mono !text-xs`} placeholder="192.168.1.20:41200" value={address}
        onChange={event => setAddress(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') onClose(); }} />
      <Button type="submit" size="sm" variant="primary" disabled={busy || !address.trim()}>{busy ? 'Adding…' : 'Add'}</Button>
    </div>
    {error ? <p role="alert" className="break-words text-xs text-red-300">{error}</p>
      : <p className="text-2xs text-slate-500">Shown under This computer on the other UAV GCS.</p>}
  </form>;
}

function ContactRow({ contact, active, onSelect }: { contact: LanContact; active: boolean; onSelect: () => void; }) {
  const last = contact.last;
  let preview: ReactNode = contact.chat ? (contact.online ? 'On this network' : 'Offline') : 'Files only';
  if (last) {
    preview = <>
      {last.direction === 'outgoing' && 'You: '}
      {last.kind === 'transfer' && <Paperclip size={11} className="mr-1 inline-block align-[-1px]" />}
      {last.text}
    </>;
  }

  return <li>
    <button type="button" aria-current={active ? 'true' : undefined} onClick={onSelect}
      className={`relative flex w-full items-center gap-2.5 px-3 py-2.5 text-left transition-colors ${active ? 'bg-slate-800' : 'hover:bg-slate-800/60'}`}>
      {active && <span className="absolute inset-y-0 left-0 w-0.5 bg-emerald-500" />}
      <ContactAvatar contact={contact} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className={`truncate text-sm ${contact.unread > 0 ? 'font-semibold text-slate-100' : 'font-medium text-slate-200'}`}>{contact.name}</span>
          {last && <span className="shrink-0 text-2xs tabular-nums text-slate-500">{listTime(last.atMs)}</span>}
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-2">
          <span className={`truncate text-xs ${contact.unread > 0 ? 'text-slate-300' : 'text-slate-500'}`}>{preview}</span>
          {contact.unread > 0 && <span className="min-w-5 shrink-0 rounded-full bg-cyan-600 px-1.5 text-center text-2xs font-semibold leading-5 text-white"
            aria-label={`${contact.unread} unread`}>{contact.unread > 99 ? '99+' : contact.unread}</span>}
        </span>
      </span>
    </button>
  </li>;
}

interface Props {
  status: LanTransferStatus;
  error: string | null;
  activeId: string | null;
  onSelect: (id: string) => void;
  onShare: () => void;
}

export default function ConversationList({ status, error, activeId, onSelect, onShare }: Props) {
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const records = useTransferAction();
  const contacts = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const matches = needle
      ? status.contacts.filter(contact => [contact.name, contact.deviceName, ...contact.addresses]
        .some(value => value.toLocaleLowerCase().includes(needle)))
      : status.contacts;
    return sortContacts(matches);
  }, [query, status.contacts]);
  const sharing = Boolean(status.share) || status.browserDownloads.some(job => job.phase === 'sending');
  const notices = [
    error,
    status.listenerError,
    status.discoveryError && 'Automatic discovery is unavailable. Add computers by address.',
    status.recordsError,
  ].filter((notice): notice is string => Boolean(notice));

  return <aside aria-label="Conversations" className="lan-list flex min-h-0 min-w-0 flex-col border-r border-slate-800 bg-slate-900">
    <ThisComputer status={status} />
    {notices.length > 0 && <div role="status" className="space-y-1 border-b border-amber-900/60 bg-amber-950/25 px-3 py-2 text-xs text-amber-300">
      {notices.map(notice => <p key={notice} className="break-words">{notice}</p>)}
    </div>}
    <div className="flex items-center gap-1.5 p-3">
      <div className="relative min-w-0 flex-1">
        <Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-slate-500" />
        <input aria-label="Search conversations" className={`${control} !h-8 pl-7 !text-xs`} placeholder="Search" value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <Button size="sm" variant={adding ? 'secondary' : 'ghost'} className="!w-8 !px-0" aria-label={adding ? 'Close add computer' : 'Add computer by address'}
        title="Add computer by address" icon={adding ? <X size={15} /> : <Plus size={16} />} onClick={() => setAdding(value => !value)} />
    </div>
    {adding && <AddComputer onClose={() => setAdding(false)} onAdded={id => { setAdding(false); onSelect(id); }} />}
    <ul aria-label="Computers" className="plot-scrollbar min-h-0 flex-1 overflow-y-auto">
      {contacts.map(contact => <ContactRow key={contact.id} contact={contact} active={contact.id === activeId} onSelect={() => onSelect(contact.id)} />)}
      {contacts.length === 0 && <li className="px-4 py-8 text-center text-xs leading-5 text-slate-500">
        {query ? 'No matching computers.' : 'Computers running UAV GCS on this network appear here. Use + to add one by address.'}
      </li>}
    </ul>
    <footer className="flex shrink-0 items-center gap-1 border-t border-slate-800 p-2">
      <Button size="sm" variant="ghost" className="flex-1" icon={<FolderOpen size={14} />} disabled={records.busy || !status.recordsDir}
        title={status.recordsDir ?? undefined} onClick={() => { void records.run(() => openLanFolder(null)); }}>Records</Button>
      <Button size="sm" variant="ghost" className="flex-1" icon={<QrCode size={14} />} onClick={onShare}>
        Browser link{sharing && <span className="h-1.5 w-1.5 rounded-full bg-cyan-400" aria-label="active" />}
      </Button>
    </footer>
  </aside>;
}
