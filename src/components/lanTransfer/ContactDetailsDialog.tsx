import { Copy } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { LanContact } from '../../models/lanTransfer';
import { setLanAlias } from '../../services/lanTransfer';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { control, copyTransferText, useTransferAction } from './lanTransferUi';

function Detail({ label, value, copy }: { label: string; value: ReactNode; copy?: string | null; }) {
  const clipboard = useTransferAction();
  return <div className="grid grid-cols-[7.5rem_minmax(0,1fr)_auto] items-start gap-2 py-2">
    <dt className="text-xs text-slate-500">{label}</dt>
    <dd className="select-text break-all text-xs text-slate-200">{value}</dd>
    {copy ? <Button size="sm" variant="ghost" className="!h-6 !w-6 !px-0" aria-label={`Copy ${label.toLowerCase()}`} disabled={clipboard.busy}
      icon={<Copy size={12} />} onClick={() => { void clipboard.run(() => copyTransferText(copy, `${label} copied`)); }} /> : <span />}
  </div>;
}

export default function ContactDetailsDialog({ contact, onClose }: { contact: LanContact; onClose: () => void; }) {
  const [alias, setAlias] = useState(contact.alias ?? '');
  const save = useTransferAction();
  const changed = alias.trim() !== (contact.alias ?? '');

  return <Modal open title={contact.name} description="Conversation details" onClose={onClose} widthClassName="w-[560px]">
    <div className="space-y-4 p-5">
      <form className="space-y-1.5" onSubmit={event => {
        event.preventDefault();
        if (changed) void save.run(() => setLanAlias(contact.id, alias));
      }}>
        <label htmlFor="lan-contact-alias" className="text-xs font-medium text-slate-300">Display name</label>
        <div className="flex gap-2">
          <input id="lan-contact-alias" className={control} maxLength={100} placeholder={contact.deviceName} value={alias} onChange={event => setAlias(event.target.value)} />
          <Button type="submit" size="md" disabled={!changed || save.busy}>Save</Button>
        </div>
        <p className="text-2xs text-slate-500">Shown only on this computer. Leave empty to use the device name. Received files go to a folder with this name.</p>
      </form>
      <dl className="divide-y divide-slate-800 border-y border-slate-800">
        <Detail label="Device name" value={contact.deviceName} />
        <Detail label="Addresses" value={contact.addresses.length ? <span className="font-mono">{contact.addresses.join(', ')}</span> : 'Unknown'} copy={contact.addresses[0]} />
        <Detail label="Messages" value={contact.chat ? 'Supported' : 'Not supported by this UAV GCS version'} />
        <Detail label="Received files" value={contact.receiveDir ?? 'Unavailable'} copy={contact.receiveDir} />
        <Detail label="History file" value={contact.saved ? contact.historyFile ?? 'Kept until UAV GCS closes' : 'Created with the first message or transfer'} copy={contact.saved ? contact.historyFile : null} />
        <Detail label="Device ID" value={<span className="font-mono">{contact.id}</span>} />
      </dl>
    </div>
  </Modal>;
}
