import { X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { useConfirmDialogStore } from '../../store/useConfirmDialogStore';

interface Props {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  widthClassName?: string;
  size?: 'default' | 'large';
}

export default function Modal({
  open,
  title,
  description,
  onClose,
  children,
  widthClassName = 'w-[640px]',
  size = 'default',
}: Props) {
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !useConfirmDialogStore.getState().current) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/55 px-6 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-modal-title"
        className={`max-w-full overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl shadow-black/40 ${size === 'large'
          ? 'flex h-[88vh] w-[1100px] flex-col'
          : `max-h-[82vh] ${widthClassName}`}`}
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-800 px-5 py-4">
          <div className="min-w-0 break-words">
            <h2 id="app-modal-title" className="text-base font-semibold text-slate-100">{title}</h2>
            {description && <p className="mt-1 text-xs text-slate-500">{description}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200"
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </header>
        <div className={size === 'large' ? 'flex min-h-0 flex-1 flex-col' : 'plot-scrollbar max-h-[calc(82vh-73px)] overflow-y-auto'}>{children}</div>
      </div>
    </div>
  );
}
