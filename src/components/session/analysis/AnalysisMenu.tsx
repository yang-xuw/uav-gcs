import { Check, Link2, MoreHorizontal, Sigma } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import AnchoredPopover from '../../ui/AnchoredPopover';
import type { SessionAnalysis } from './SessionAnalysis';

export default function AnalysisMenu({ analysis, onDerived }: { analysis: SessionAnalysis; onDerived?: () => void }) {
  const linked = useSyncExternalStore(analysis.subscribe, () => analysis.getSnapshot().linked);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null), popover = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent | FocusEvent) => {
      if (!button.current?.contains(event.target as Node) && !popover.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    popover.current?.querySelector<HTMLButtonElement>('button')?.focus();
    window.addEventListener('pointerdown', outside); window.addEventListener('focusin', outside); window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointerdown', outside); window.removeEventListener('focusin', outside); window.removeEventListener('keydown', escape); };
  }, [open]);
  return <>
    <button ref={button} type="button" aria-label="Analysis tools" title={linked ? 'Analysis tools · Time linked' : 'Analysis tools'}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(value => !value)}
      className={`flex h-7 w-7 items-center justify-center rounded hover:bg-slate-800 ${linked ? 'text-emerald-400' : 'text-slate-400'}`}>
      {linked ? <Link2 size={15} /> : <MoreHorizontal size={17} />}
    </button>
    <AnchoredPopover open={open} anchorRef={button} ref={popover} width={256} maxHeight={240}
      className="rounded-lg border border-slate-700 bg-slate-950 p-1 shadow-xl">
      <div role="dialog" aria-label="Analysis tools" className="text-xs text-slate-300">
        <button type="button" aria-pressed={linked} onClick={() => analysis.setLinked(!linked)} className="flex h-8 w-full items-center gap-2 rounded px-2 hover:bg-slate-800">
          <Link2 size={14} />Link time across views<span className="flex-1" />{linked && <Check size={14} />}
        </button>
        {onDerived && <button type="button" onClick={() => { setOpen(false); onDerived(); }} className="flex h-8 w-full items-center gap-2 rounded px-2 hover:bg-slate-800"><Sigma size={14} />Calculated curves…</button>}
      </div>
    </AnchoredPopover>
  </>;
}
