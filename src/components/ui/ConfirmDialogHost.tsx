import { AlertTriangle, CircleHelp, ShieldAlert } from 'lucide-react';
import { useEffect, useRef } from 'react';
import {
  settleConfirmation,
  useConfirmDialogStore,
  type ConfirmationTone,
} from '../../store/useConfirmDialogStore';
import Button from './Button';

const TONE_STYLES: Record<ConfirmationTone, { icon: typeof CircleHelp; iconClass: string }> = {
  default: { icon: CircleHelp, iconClass: 'bg-cyan-950/50 text-cyan-300' },
  warning: { icon: AlertTriangle, iconClass: 'bg-amber-950/50 text-amber-300' },
  danger: { icon: ShieldAlert, iconClass: 'bg-red-950/50 text-red-300' },
};

export default function ConfirmDialogHost() {
  const current = useConfirmDialogStore((state) => state.current);
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!current) return undefined;
    cancelRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') settleConfirmation(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [current]);

  if (!current) return null;

  const tone = current.tone ?? 'default';
  const toneStyle = TONE_STYLES[tone];
  const Icon = toneStyle.icon;

  return (
    <div className="fixed inset-0 z-[12000] flex items-center justify-center bg-black/60 px-6 backdrop-blur-[2px]">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`confirm-title-${current.id}`}
        aria-describedby={`confirm-message-${current.id}`}
        className="w-[440px] max-w-full rounded-xl border border-slate-700 bg-slate-900 shadow-2xl shadow-black/50"
      >
        <div className="flex items-start gap-4 px-5 py-5">
          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${toneStyle.iconClass}`}>
            <Icon size={19} />
          </span>
          <div className="min-w-0 pt-0.5">
            <h2 id={`confirm-title-${current.id}`} className="text-base font-semibold text-slate-100">
              {current.title}
            </h2>
            <p id={`confirm-message-${current.id}`} className="mt-2 max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words text-sm leading-6 text-slate-400">
              {current.message}
            </p>
          </div>
        </div>
        <footer className="flex justify-end gap-2 border-t border-slate-800 bg-slate-950/40 px-5 py-4">
          <Button ref={cancelRef} onClick={() => settleConfirmation(false)}>
            {current.cancelLabel ?? 'Cancel'}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            className={tone === 'warning' ? 'bg-amber-600 hover:bg-amber-500' : ''}
            onClick={() => settleConfirmation(true)}
          >
            {current.confirmLabel ?? 'Continue'}
          </Button>
        </footer>
      </div>
    </div>
  );
}
