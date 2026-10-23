import { MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Px4ParameterMetadataPack } from '../../../../data/px4ParameterMetadata';
import AnchoredPopover from '../../../ui/AnchoredPopover';

export type ProtocolChoice = 'auto' | 'standard' | 'hammer';
export default function ParameterOptions({ protocol, onProtocol, packs, metadataPack, onMetadataPack, status, busy, onStop }: {
  protocol: ProtocolChoice; onProtocol: (value: ProtocolChoice) => void; packs: Px4ParameterMetadataPack[];
  metadataPack: string; onMetadataPack: (value: string) => void; status: string; busy: boolean; onStop: () => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null), popover = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent | FocusEvent) => {
      if (!button.current?.contains(event.target as Node) && !popover.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    window.addEventListener('pointerdown', outside); window.addEventListener('focusin', outside); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', outside); window.removeEventListener('focusin', outside); window.removeEventListener('keydown', key); };
  }, [open]);
  return <><button type="button" ref={button} aria-label="Parameter options" title="Parameter options" aria-expanded={open} aria-haspopup="dialog"
    className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-slate-800" onClick={() => setOpen(value => !value)}><MoreHorizontal size={17} /></button>
    <AnchoredPopover open={open} anchorRef={button} ref={popover} width={280} maxHeight={320} className="rounded-xl border border-slate-700 bg-slate-950 p-3 shadow-xl">
      <div role="dialog" aria-label="Parameter options" className="space-y-3 text-xs">
        <label className="block text-slate-500">Protocol<select aria-label="Parameter protocol" value={protocol} disabled={busy} onChange={event => onProtocol(event.target.value as ProtocolChoice)} className="mt-1 block h-8 w-full rounded-md border border-slate-700 bg-slate-900 px-2 text-slate-300">
          <option value="auto">Automatic</option><option value="standard">MAVLink standard / PX4</option><option value="hammer">Flying Hammer</option>
        </select></label>
        {packs.some(pack => pack.id !== 'none') && <label className="block text-slate-500">PX4 metadata<select aria-label="PX4 metadata" value={metadataPack} onChange={event => onMetadataPack(event.target.value)} className="mt-1 block h-8 w-full rounded-md border border-slate-700 bg-slate-900 px-2 text-slate-300">
          <option value="auto">Automatic</option>{packs.filter(pack => pack.id !== 'none').map(pack => <option key={pack.id} value={pack.id}>{pack.label}</option>)}
        </select></label>}
        <p className="text-slate-500">{status}</p>
        {busy && <button type="button" onClick={() => { onStop(); setOpen(false); }} className="h-8 w-full rounded-md border border-slate-700 text-slate-300 hover:bg-slate-800">Stop parameter download</button>}
      </div>
    </AnchoredPopover></>;
}
