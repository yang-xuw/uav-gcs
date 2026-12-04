import { isTauri } from '@tauri-apps/api/core';
import { SendHorizontal } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { LanContact } from '../../models/lanTransfer';
import { sendLanFiles } from '../../services/lanTransfer';
import { saveSessionSnapshot } from '../../services/SessionArchive';
import { useLanTransferStore } from '../../store/useLanTransferStore';
import { showToast } from '../../store/useToastStore';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import ContactAvatar from './ContactAvatar';

/** What to send: a document as it is on disk, or a snapshot of a live session's current data. */
export type LanSendRequest =
  | { kind: 'file'; name: string; path: string; }
  | { kind: 'snapshot'; name: string; sessionId: string; };

interface Props {
  request: LanSendRequest;
  onClose: () => void;
  onOpenConversation: (contactId: string) => void;
  onOpenLanTransfer: () => void;
}

type Step = { contactId: string; label: 'Saving snapshot…' | 'Sending…'; };

function fileName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

/** Online computers first, then by name. */
function sendOrder(contacts: LanContact[]): LanContact[] {
  return [...contacts].sort((left, right) => Number(right.online) - Number(left.online)
    || left.name.localeCompare(right.name));
}

export default function SendToComputerDialog({ request, onClose, onOpenConversation, onOpenLanTransfer }: Props) {
  const status = useLanTransferStore(state => state.status);
  const serviceError = useLanTransferStore(state => state.error);
  const contacts = useMemo(() => sendOrder(status?.contacts ?? []), [status?.contacts]);
  const [step, setStep] = useState<Step | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One snapshot per dialog: choosing another computer after a failure sends the same file.
  const snapshot = useRef<string | null>(null);
  const open = useRef(true);

  useEffect(() => {
    open.current = true;
    return () => { open.current = false; };
  }, []);

  const send = async (contact: LanContact) => {
    setError(null);
    try {
      let path = request.kind === 'file' ? request.path : snapshot.current;
      if (path === null && request.kind === 'snapshot') {
        setStep({ contactId: contact.id, label: 'Saving snapshot…' });
        path = (await saveSessionSnapshot(request.sessionId)).path;
        snapshot.current = path;
      }
      // Closing the dialog while the snapshot is saved cancels sending; the snapshot stays in session/.
      if (!open.current || path === null) return;
      setStep({ contactId: contact.id, label: 'Sending…' });
      await sendLanFiles(contact.id, [path]);
      showToast({
        tone: 'success',
        title: `Sending to ${contact.name}`,
        message: fileName(path),
        action: { label: 'Open conversation', run: () => onOpenConversation(contact.id) },
      });
      if (open.current) onClose();
    } catch (caught) {
      if (!open.current) {
        showToast({ tone: 'error', title: `Not sent to ${contact.name}`, message: String(caught) });
        return;
      }
      setError(String(caught));
      setStep(null);
    }
  };

  const description = request.kind === 'file'
    ? request.name
    : `${request.name}: the current data is saved as a UGS snapshot in the session folder, then sent.`;

  let body;
  if (!status) {
    body = <p className={`px-5 py-8 text-center text-xs ${serviceError ? 'text-red-400' : 'text-slate-500'}`}>
      {serviceError ?? (isTauri() ? 'Starting LAN Transfer…' : 'Open the desktop app to use LAN Transfer.')}
    </p>;
  } else if (contacts.length === 0) {
    body = <div className="space-y-3 px-5 py-8 text-center">
      <p className="text-xs leading-5 text-slate-500">No other UAV GCS computers were found on this network.</p>
      <Button size="sm" onClick={onOpenLanTransfer}>Add a computer by address…</Button>
    </div>;
  } else {
    body = <ul aria-label="Computers" className="divide-y divide-slate-800">
      {contacts.map(contact => {
        const current = step?.contactId === contact.id ? step : null;
        return <li key={contact.id}>
          <button type="button" disabled={step !== null} onClick={() => { void send(contact); }}
            className="group flex w-full items-center gap-3 px-5 py-2.5 text-left transition-colors hover:bg-slate-800/70 disabled:cursor-default disabled:hover:bg-transparent">
            <ContactAvatar contact={contact} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-slate-100">{contact.name}</span>
              <span className="block truncate text-xs text-slate-500">
                <span className={contact.online ? 'text-emerald-400' : undefined}>{contact.online ? 'Online' : 'Offline'}</span>
                {contact.addresses[0] && <span className="font-mono"> · {contact.addresses[0]}</span>}
              </span>
            </span>
            {current
              ? <span role="status" className="shrink-0 text-xs text-cyan-300">{current.label}</span>
              : <SendHorizontal size={15} className="shrink-0 text-slate-600 group-hover:text-cyan-300" aria-hidden="true" />}
          </button>
        </li>;
      })}
    </ul>;
  }

  return <Modal open title="Send to computer" description={description} onClose={onClose} widthClassName="w-[460px]">
    {error && <p role="alert" className="break-words border-b border-amber-900/60 bg-amber-950/25 px-5 py-2 text-xs text-amber-300">{error}</p>}
    {body}
  </Modal>;
}
