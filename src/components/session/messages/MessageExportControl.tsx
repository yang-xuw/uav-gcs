import { Download } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { RecordBuffer } from '../../../data/RecordBuffer';
import type { DecodedMessage } from '../../../models/session';
import { captureMessageExportSelection, exportMessages, useMessageExports, type MessageExportFormat, type MessageExportSelection } from '../../../services/messageExport';
import type { DecodedMessageGroup } from '../../../store/session/types';
import { useSessionStore } from '../../../store/useSessionStore';
import { showToast } from '../../../store/useToastStore';
import Button from '../../ui/Button';
import Modal from '../../ui/Modal';

interface Props {
  sessionId: string;
  groups: DecodedMessageGroup[];
  selected: DecodedMessageGroup | null;
  pausedHistory: RecordBuffer<DecodedMessage> | null;
  fileHistory?: boolean;
  disabled?: boolean;
}
interface DialogSelection extends MessageExportSelection { selected: DecodedMessageGroup | null; }

export default function MessageExportControl({ sessionId, groups, selected, pausedHistory, fileHistory, disabled }: Props) {
  const [selection, setSelection] = useState<DialogSelection | null>(null);
  const [format, setFormat] = useState<MessageExportFormat>('jsonl');
  const [onlySelected, setOnlySelected] = useState(false);
  const retained = useSessionStore(state => (pausedHistory ?? state.messageHistoryBySession[sessionId])?.length);
  const job = useMessageExports(state => state[sessionId]);
  const open = () => {
    const state = useSessionStore.getState();
    if (!state.sessionsById[sessionId]) return;
    const peerId = state.selectedPeerBySession[sessionId] ?? null;
    const captured = captureMessageExportSelection(state, sessionId, groups, peerId, Boolean(fileHistory), pausedHistory);
    setSelection({ ...captured, selected });
    setOnlySelected(false);
  };
  const submit = async () => {
    if (!selection) return;
    setSelection(null);
    try {
      const result = await exportMessages(selection, onlySelected ? selection.selected?.messageKey ?? null : null, format);
      if (result) showToast({ tone: 'success', title: `Exported ${result.written.toLocaleString()} messages`, message: result.path });
    } catch (error) {
      showToast({ tone: 'error', title: 'Could not export messages', message: error instanceof Error ? error.message : String(error) });
    }
  };
  if (job) return <Button size="sm" variant="ghost" onClick={() => job.controller.abort()}
    title="Cancel message export">Cancel export · {job.written.toLocaleString()}</Button>;
  const selectStyle = 'mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-200';
  return <>
    <Button size="sm" variant="ghost" icon={<Download size={14} />} disabled={disabled || (retained === undefined ? !groups.length : !retained)}
      onClick={open} aria-label="Export decoded messages">Export…</Button>
    {selection && createPortal(<Modal open title="Export decoded messages" widthClassName="w-[420px]" onClose={() => setSelection(null)}>
      <div className="space-y-4 p-5">
        <label className="block text-xs text-slate-400">Messages
          <select className={selectStyle} value={onlySelected ? 'selected' : 'all'} onChange={event => setOnlySelected(event.target.value === 'selected')}>
            <option value="all">{selection.source.kind === 'history' ? 'All retained messages for this source' : 'All listed message types'}</option>
            {selection.selected && <option value="selected">{selection.selected.messageName} (selected type)</option>}
          </select>
        </label>
        <p className="text-xs text-slate-400">{selection.source.kind === 'snapshots'
          ? 'This archive contains one saved message per type.'
          : selection.source.kind === 'log' ? 'Reads each indexed record, in time order within each type.'
            : selection.source.peerId ? 'Includes retained records from the selected peer in receive order.'
              : `Includes ${selection.source.history.length.toLocaleString()} retained records before type selection, in receive order.`}</p>
        <label className="block text-xs text-slate-400">File format
          <select className={selectStyle} value={format} onChange={event => {
            const value = event.target.value;
            if (value === 'json' || value === 'jsonl' || value === 'csv') setFormat(value);
          }}>
            <option value="jsonl">JSON Lines (.jsonl) — one message per line</option>
            <option value="json">JSON (.json) — message array</option>
            <option value="csv">CSV (.csv) — one row per field</option>
          </select>
        </label>
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={() => setSelection(null)}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={() => void submit()}>Save file…</Button>
        </div>
      </div>
    </Modal>, document.body)}
  </>;
}
