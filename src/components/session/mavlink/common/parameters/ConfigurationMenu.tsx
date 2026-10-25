import { useEffect, useRef, useState, type ReactNode } from 'react';
import AnchoredPopover from '../../../../ui/AnchoredPopover';

export default function ConfigurationMenu({ label, button, children, width = 320, className = '' }: {
  label: string; button: ReactNode; children: (close: () => void) => ReactNode; width?: number; className?: string;
}) {
  const [open, setOpen] = useState(false), anchor = useRef<HTMLButtonElement>(null), popover = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!anchor.current?.contains(event.target as Node) && !popover.current?.contains(event.target as Node)) setOpen(false); };
    const keyboard = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); anchor.current?.focus(); } };
    window.addEventListener('pointerdown', outside); window.addEventListener('keydown', keyboard);
    return () => { window.removeEventListener('pointerdown', outside); window.removeEventListener('keydown', keyboard); };
  }, [open]);
  return <><button type="button" ref={anchor} aria-label={label} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(value => !value)} className={className}>{button}</button>
    <AnchoredPopover open={open} anchorRef={anchor} ref={popover} width={width} maxHeight={520} className="plot-scrollbar rounded-xl border border-slate-700 bg-slate-950 p-4 shadow-xl">
      <div role="dialog" aria-label={label}>{children(() => setOpen(false))}</div>
    </AnchoredPopover></>;
}
