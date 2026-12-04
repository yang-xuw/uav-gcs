import { AlertTriangle, ArrowRight, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useEffect } from 'react';
import { useToastStore, type ToastMessage, type ToastTone } from '../../store/useToastStore';

const TONE_STYLES: Record<ToastTone, { icon: typeof Info; border: string; iconClass: string }> = {
  success: { icon: CheckCircle2, border: 'border-emerald-800', iconClass: 'text-emerald-400' },
  info: { icon: Info, border: 'border-cyan-800', iconClass: 'text-cyan-400' },
  warning: { icon: AlertTriangle, border: 'border-amber-800', iconClass: 'text-amber-400' },
  error: { icon: XCircle, border: 'border-red-800', iconClass: 'text-red-400' },
};

function ToastItem({ message }: { message: ToastMessage }) {
  const dismiss = useToastStore((state) => state.dismiss);
  const style = TONE_STYLES[message.tone];
  const Icon = style.icon;

  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(message.id), message.durationMs);
    return () => window.clearTimeout(timer);
  }, [dismiss, message.durationMs, message.id]);

  const content = <>
    <Icon size={17} className={`mt-0.5 shrink-0 ${style.iconClass}`} />
    <span className="min-w-0 flex-1">
      <span className="block break-words text-sm font-medium text-slate-200">{message.title}</span>
      {message.message && <span className="mt-1 block break-words text-xs leading-5 text-slate-500">{message.message}</span>}
    </span>
  </>;

  return (
    <div
      role={message.tone === 'error' ? 'alert' : 'status'}
      className={`flex w-80 max-w-[calc(100vw-2rem)] items-start gap-3 rounded-xl border bg-slate-900/95 px-4 py-3 shadow-xl shadow-black/30 backdrop-blur ${style.border}`}
    >
      {message.action ? <button
        type="button"
        className="flex min-w-0 flex-1 items-start gap-3 rounded-md text-left hover:bg-slate-800/50 focus-visible:outline focus-visible:outline-cyan-500"
        aria-label={message.action.label}
        onClick={() => {
          dismiss(message.id);
          message.action?.run();
        }}
      >{content}<ArrowRight size={15} className="mt-0.5 shrink-0 text-cyan-400" /></button>
        : <div className="flex min-w-0 flex-1 items-start gap-3">{content}</div>}
      <button
        type="button"
        onClick={() => dismiss(message.id)}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-800 hover:text-slate-300"
        aria-label="Dismiss notification"
      >
        <X size={13} />
      </button>
    </div>
  );
}

export default function ToastHost() {
  const messages = useToastStore((state) => state.messages);

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[13000] flex flex-col items-end gap-2">
      {messages.map((message) => (
        <div key={message.id} className="pointer-events-auto">
          <ToastItem message={message} />
        </div>
      ))}
    </div>
  );
}

