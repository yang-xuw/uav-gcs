import type { LanContact } from '../../models/lanTransfer';
import { avatarTone, initials } from './lanTransferUi';

export default function ContactAvatar({ contact, size = 'md' }: { contact: Pick<LanContact, 'id' | 'name' | 'online'>; size?: 'md' | 'lg'; }) {
  const box = size === 'lg' ? 'h-10 w-10 text-sm' : 'h-9 w-9 text-xs';
  return <span className={`relative grid shrink-0 place-items-center rounded-full font-semibold ${box} ${avatarTone(contact.id)}`} aria-hidden="true">
    {initials(contact.name)}
    <span className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-slate-900 ${contact.online ? 'bg-emerald-400' : 'bg-slate-600'}`} />
  </span>;
}
