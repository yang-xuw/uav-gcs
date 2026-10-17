import { displayFieldName, displayFieldPath, localFieldKey } from '../../../models/fieldNames';
import type { DecodedMessage } from '../../../models/session';

export default function DecodedMessageFields({ message }: { message: DecodedMessage; }) {
  return <div className="space-y-4">
    <section>
      <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Fields</h4>
      <dl className="space-y-1 text-xs">
        {message.fields.map(field => {
          const name = displayFieldName(localFieldKey(message, field.key));
          return <div key={field.key} data-message-field-key={field.key} className="grid grid-cols-[minmax(8rem,1fr)_minmax(0,2fr)_auto] items-start gap-x-3 py-0.5 font-mono leading-relaxed">
            <dt className="break-words text-slate-400" title={`${displayFieldPath(message, field.key)} (${field.kind})`}>{name}</dt>
            <dd className="whitespace-pre-wrap break-all text-slate-200">
              {field.kind === 'array' ? JSON.stringify(field.value) : field.value == null ? '—' : String(field.value)}
              {field.kind === 'number' && field.unit && <span className="ml-2 text-slate-500">{field.unit}</span>}
            </dd>
            <dd className="text-2xs uppercase text-slate-600" aria-label="Field type">{field.kind}</dd>
          </div>;
        })}
      </dl>
    </section>
    {message.meta && Object.keys(message.meta).length > 0 && <details className="text-xs text-slate-500">
      <summary className="cursor-pointer py-1 hover:text-slate-300">Metadata</summary>
      <dl className="mt-1 space-y-1 font-mono">
        {Object.entries(message.meta).map(([key, value]) => <div key={key} className="flex gap-3">
          <dt className="min-w-32">{key}</dt><dd className="break-all">{value === null ? 'null' : String(value)}</dd>
        </div>)}
      </dl>
    </details>}
  </div>;
}
