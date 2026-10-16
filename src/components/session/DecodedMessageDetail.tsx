import type { DecodedMessageGroup } from '../../store/session/types';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  group: DecodedMessageGroup | null;
  displayedRateHz: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmtTs(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const mmm = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function DecodedMessageDetail({ group, displayedRateHz }: Props) {
  if (!group) {
    return (
      <div className="flex items-center justify-center h-full text-xs text-slate-600">
        Select a decoded group to inspect
      </div>
    );
  }

  const fields = group.lastMessage.fields;
  const meta = group.lastMessage.meta;

  return (
    <div className="h-full overflow-y-auto p-3 [&::-webkit-scrollbar]:hidden">
      {/* Summary */}
      <div className="mb-4">
        <h3 className="text-sm font-semibold text-slate-200">{group.messageName}</h3>
        <p className="text-[10px] text-slate-500 mt-0.5">{group.messageKey}</p>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-2 mb-4">
        <Stat label="Count" value={group.count.toLocaleString()} />
        <Stat label="Rate" value={`${displayedRateHz.toFixed(1)} Hz`} />
        <Stat label="Last Seen" value={fmtTs(group.lastSeenMs)} />
      </div>

      {/* Fields */}
      <div className="mb-4">
        <h4 className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
          Fields
        </h4>
        <div className="space-y-1">
          {fields.map((f) => (
            <div
              key={f.key}
              className="flex items-start gap-2 text-[11px] font-mono leading-relaxed"
            >
              <span className="text-slate-500 shrink-0 min-w-[100px]">{f.key}</span>
              <span className="text-slate-300 break-all">
                {f.kind === 'number' && (
                  <>
                    {f.value ?? '—'}
                    {f.unit && <span className="text-slate-500 ml-1">{f.unit}</span>}
                  </>
                )}
                {f.kind === 'string' && f.value}
                {f.kind === 'boolean' && (f.value ? 'true' : 'false')}
                {f.kind === 'array' && JSON.stringify(f.value)}
              </span>
              <span className="text-[10px] text-slate-600 shrink-0 uppercase">
                {f.kind}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Metadata */}
      {meta && Object.keys(meta).length > 0 && (
        <div>
          <h4 className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
            Metadata
          </h4>
          <div className="space-y-1">
            {Object.entries(meta).map(([key, value]) => (
              <div
                key={key}
                className="flex items-start gap-2 text-[11px] font-mono leading-relaxed"
              >
                <span className="text-slate-500 shrink-0 min-w-[120px]">{key}</span>
                <span className="text-slate-400">{value === null ? 'null' : String(value)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string; }) {
  return (
    <div className="bg-slate-800 rounded px-2 py-1.5">
      <div className="text-[10px] text-slate-500">{label}</div>
      <div className="text-xs text-slate-200 font-mono tabular-nums">{value}</div>
    </div>
  );
}
