import { isTauri } from '@tauri-apps/api/core';
import { MessagesSquare } from 'lucide-react';
import { useEffect, useState } from 'react';
import { openLanConversation } from '../../services/lanTransfer';
import { useLanTransferStore } from '../../store/useLanTransferStore';
import BrowserShareDialog from './BrowserShareDialog';
import Conversation from './Conversation';
import ConversationList from './ConversationList';
import './lanTransfer.css';

interface Props {
  active?: boolean;
  /** Shows a received log or archive that was opened from a conversation. */
  onOpenSession?: (sessionId: string) => void;
}

/**
 * Conversations with other UAV GCS computers on the local network. Self-contained so it can
 * move from Tools to its own workspace without changes.
 */
export default function LanTransferPanel({ active = true, onOpenSession }: Props) {
  const status = useLanTransferStore(state => state.status);
  const error = useLanTransferStore(state => state.error);
  const activeContactId = useLanTransferStore(state => state.activeContactId);
  const [listShown, setListShown] = useState(false);
  const [shownFor, setShownFor] = useState(activeContactId);
  const [sharing, setSharing] = useState(false);

  // A conversation opened from a notification replaces the narrow list view.
  if (shownFor !== activeContactId) {
    setShownFor(activeContactId);
    setListShown(false);
  }

  // Tools stays mounted while another workspace is shown, so visibility follows `active`.
  useEffect(() => {
    useLanTransferStore.setState({ panelVisible: active });
    return () => useLanTransferStore.setState({ panelVisible: false });
  }, [active]);

  if (!status) return <div className="p-5">
    <h1 className="text-sm font-semibold text-slate-100">LAN Transfer</h1>
    <p className={`mt-2 text-xs ${error ? 'text-red-400' : 'text-slate-500'}`}>{error ?? (isTauri() ? 'Starting the transfer service…' : 'Open the desktop app to use LAN Transfer.')}</p>
  </div>;

  const contact = status.contacts.find(item => item.id === activeContactId) ?? null;
  const view = contact && !listShown ? 'conversation' : 'list';

  return <div className="lan-host h-full min-h-0">
    <div className="lan-chat h-full min-h-0" data-view={view}>
      <ConversationList status={status} error={error} activeId={contact?.id ?? null} onShare={() => setSharing(true)}
        onSelect={id => { openLanConversation(id); setListShown(false); }} />
      {contact ? <Conversation key={contact.id} contact={contact} active={active} transfers={status.transfers}
        onBack={() => setListShown(true)} onOpenSession={onOpenSession} />
        : <div className="lan-conversation grid place-items-center bg-slate-950 p-6 text-center">
          <div className="max-w-sm space-y-2">
            <MessagesSquare size={28} className="mx-auto text-slate-600" />
            <p className="text-sm text-slate-300">Choose a computer to start a conversation</p>
            <p className="text-xs leading-5 text-slate-500">Send messages, files and folders to other computers running UAV GCS on this network. History and received files are kept under {status.recordsDir ?? 'the Documents folder'}.</p>
          </div>
        </div>}
    </div>
    {sharing && <BrowserShareDialog status={status} onClose={() => setSharing(false)} />}
  </div>;
}
