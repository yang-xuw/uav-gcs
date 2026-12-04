interface Props {
  clientName: string;
  detail?: string;
  text: string;
  action: string;
  disabled?: boolean;
  onApply: () => void;
  onDismiss: () => void;
}

export default function OperatorDraftReview({ clientName, detail, text, action, disabled, onApply, onDismiss }: Props) {
  return <section aria-label="Automation draft" className="shrink-0 space-y-1.5 border-b border-slate-800 bg-slate-900 px-3 py-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 break-words text-slate-400">Draft from {clientName}</span>
      {detail && <span className="text-slate-500">{detail}</span>}
      <div className="flex-1" />
      <button type="button" disabled={disabled}
        onClick={event => { if (event.nativeEvent.isTrusted) onApply(); }}
        className="rounded border border-emerald-700 px-2 py-1 text-emerald-300 disabled:opacity-50">{action}</button>
      <button type="button" onClick={onDismiss} className="rounded px-2 py-1 text-slate-400 hover:bg-slate-800">Dismiss</button>
    </div>
    {text && <pre className="m-0 max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-slate-300">{text}</pre>}
  </section>;
}
