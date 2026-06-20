import { useEffect, useRef, useState } from 'react';
import { useSessionStore } from '../../store/useSessionStore';
import { sendSessionText, sendSessionHex, sendSessionBytes } from '../../services/SessionBridge';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function SendComposer({ sessionId }: Props) {
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const config = useSessionStore((s) => s.sessionsById[sessionId] ?? null);

  const [mode, setMode] = useState<'text' | 'hex'>('text');
  const [textDraft, setTextDraft] = useState('');
  const [hexDraft, setHexDraft] = useState('');
  const [lineEnding, setLineEnding] = useState<'none' | 'lf' | 'crlf'>('none');
  const [repeatCount, setRepeatCount] = useState(1);
  const [intervalMs, setIntervalMs] = useState(100);
  const [sentCount, setSentCount] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const countRef = useRef(0);

  // Reset on session change.
  useEffect(() => {
    setMode('text');
    setTextDraft('');
    setHexDraft('');
    setLineEnding('none');
    setRepeatCount(1);
    setIntervalMs(100);
    setSentCount(0);
    setSending(false);
    setError(null);
  }, [sessionId]);

  // Cleanup timer on unmount.
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, []);

  const isFile = config?.transport.kind === 'file';
  const isConnected = status === 'connected' || status === 'ready';
  const canSend = isConnected && !isFile && !sending;

  // Text validation
  const textValid = textDraft.length > 0 || lineEnding !== 'none';

  // Hex validation: empty + line ending is ok, just send line ending bytes
  const normalizedHex = hexDraft.replace(/[\s\r\n\t]/g, '');
  const hexEmpty = normalizedHex.length === 0;
  const hexOdd = normalizedHex.length % 2 !== 0;
  const hexInvalid = /[^0-9a-fA-F]/.test(normalizedHex);
  const hexValid = (!hexEmpty || lineEnding !== 'none') && !hexOdd && !hexInvalid;

  const lineEndingBytes =
    lineEnding === 'lf' ? new Uint8Array([0x0a])
    : lineEnding === 'crlf' ? new Uint8Array([0x0d, 0x0a])
    : null;

  const canSubmit = (mode === 'text' && textValid) || (mode === 'hex' && hexValid);

  // --- Send one payload ---

  const sendOnce = async () => {
    if (mode === 'text') {
      let payload = textDraft;
      if (lineEnding === 'lf') payload += '\n';
      else if (lineEnding === 'crlf') payload += '\r\n';
      await sendSessionText(sessionId, payload);
    } else {
      const hexPayload = normalizedHex;
      if (hexPayload.length > 0) {
        const hexBytes = new Uint8Array(hexPayload.length / 2);
        for (let i = 0; i < hexPayload.length; i += 2) {
          hexBytes[i / 2] = parseInt(hexPayload.substring(i, i + 2), 16);
        }
        if (lineEndingBytes) {
          const combined = new Uint8Array(hexBytes.length + lineEndingBytes.length);
          combined.set(hexBytes);
          combined.set(lineEndingBytes, hexBytes.length);
          await sendSessionBytes(sessionId, Array.from(combined));
        } else {
          await sendSessionHex(sessionId, hexPayload);
        }
      } else {
        await sendSessionBytes(sessionId, Array.from(lineEndingBytes!));
      }
    }
  };

  // --- Start repeat send ---

  const isInfinite = repeatCount === 0;
  const isSingleShot = repeatCount === 1;

  const startSend = async () => {
    if (!canSend || !canSubmit) return;

    const total = isInfinite ? Infinity : Math.max(1, Math.min(repeatCount, 100000));
    const interval = Math.max(1, Math.min(intervalMs, 100000));

    // Single shot: fire and forget, no state change, no flicker
    if (isSingleShot) {
      try {
        await sendOnce();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
      return;
    }

    setSending(true);
    setSentCount(0);
    setError(null);
    countRef.current = 0;

    try {
      await sendOnce();
      countRef.current = 1;
      setSentCount(1);

      if (countRef.current >= total) {
        setSending(false);
        return;
      }

      timerRef.current = setInterval(async () => {
        try {
          await sendOnce();
          countRef.current += 1;
          setSentCount(countRef.current);

          if (!isInfinite && countRef.current >= total) {
            if (timerRef.current) clearInterval(timerRef.current);
            timerRef.current = null;
            setSending(false);
          }
        } catch (e) {
          if (timerRef.current) clearInterval(timerRef.current);
          timerRef.current = null;
          setError(e instanceof Error ? e.message : String(e));
          setSending(false);
        }
      }, interval);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSending(false);
    }
  };

  const stopSend = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setSending(false);
  };

  // --- Clamp helpers: 0 = infinite ---

  const clampCount = (v: number) => Math.max(0, Math.min(v, 100000));
  const clampInterval = (v: number) => Math.max(1, Math.min(v, 100000));

  const wheelStep = (v: number) => {
    const raw = Math.pow(10, Math.max(0, Math.floor(Math.log10(v))));
    return (v === raw && v >= 100) ? raw / 10 : raw;
  };

  // --- Button label ---

  const btnLabel = sending
    ? isInfinite ? `Stop (${sentCount})` : `Stop (${sentCount}/${repeatCount})`
    : repeatCount === 0 ? 'Send ∞'
    : repeatCount > 1 ? `Send x${repeatCount}`
    : 'Send';

  const isMulti = repeatCount > 1 || isInfinite;

  return (
    <div className="flex flex-col bg-slate-950">
      {/* Composer toolbar */}
      <div className="flex items-center gap-2 px-3 py-1 border-b border-slate-800 bg-slate-900 text-xs">
        <div className="flex h-6 items-center overflow-hidden rounded border border-slate-700 bg-slate-950">
          <button
            type="button"
            onClick={() => { setMode('text'); setError(null); }}
            className={`w-9 h-full text-[10px] transition-colors ${
              mode === 'text' ? 'bg-emerald-900/40 text-emerald-300' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            Text
          </button>
          <button
            type="button"
            onClick={() => { setMode('hex'); setError(null); }}
            className={`w-9 h-full text-[10px] border-l border-slate-700 transition-colors ${
              mode === 'hex' ? 'bg-emerald-900/40 text-emerald-300' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            Hex
          </button>
        </div>

        <div className="flex-1" />

        <span className="w-32 text-right text-[10px]">
          {isFile && <span className="text-amber-500">Read-only (file)</span>}
          {!isConnected && !isFile && <span className="text-slate-600">Connect to send</span>}
          {isConnected && !isFile && <span className="text-emerald-600">Ready to send</span>}
        </span>
      </div>

      {/* Input area */}
      <div className="flex flex-col p-2 gap-2">
        {error && (
          <div className="bg-red-900/40 border border-red-700 rounded px-3 py-1.5 text-xs text-red-300">
            {error}
          </div>
        )}

        <textarea
          value={mode === 'text' ? textDraft : hexDraft}
          onChange={(e) => {
            if (mode === 'text') setTextDraft(e.target.value);
            else setHexDraft(e.target.value);
            setError(null);
          }}
          placeholder={mode === 'text' ? 'Type payload to send...' : 'Hex payload (e.g. 0A 1B 2C)'}
          className="h-20 bg-slate-800 border border-slate-700 rounded px-3 py-2 text-sm text-slate-200 font-mono resize-none focus:outline-none focus:border-emerald-500 disabled:opacity-50"
          style={{ scrollbarColor: '#475569 #1e293b', scrollbarWidth: 'thin' }}
          disabled={!canSend}
        />

        {/* Validation hints */}
        <div className="h-4 text-[10px]">
          {mode === 'text' ? (
            !textValid && <span className="text-slate-600">Payload is empty (line ending only is valid)</span>
          ) : (
            <>
              {hexDraft.length > 0 && !hexEmpty && hexOdd && <span className="text-amber-500">Odd number of hex chars</span>}
              {hexDraft.length > 0 && hexInvalid && <span className="text-red-500">Contains non-hex characters</span>}
            </>
          )}
        </div>

        {/* Bottom row */}
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-500">Ending:</span>
          <select
            value={lineEnding}
            onChange={(e) => setLineEnding(e.target.value as 'none' | 'lf' | 'crlf')}
            disabled={sending}
            className="h-6 bg-slate-800 border border-slate-700 rounded px-1 text-[10px] text-slate-200 focus:outline-none focus:border-emerald-500 disabled:opacity-50"
          >
            <option value="none">NONE</option>
            <option value="lf">LF</option>
            <option value="crlf">CRLF</option>
          </select>

          <div className="flex-1" />

          {/* Repeat count */}
          <span className="text-[10px] text-slate-500">Count:</span>
          <input
            type="number"
            value={repeatCount}
            onChange={(e) => setRepeatCount(clampCount(Number(e.target.value)))}
            onWheel={(e) => {
              e.preventDefault();
              setRepeatCount((cur) => {
                const s = cur === 0 ? 1 : wheelStep(cur);
                return clampCount(cur + (e.deltaY < 0 ? s : -s));
              });
            }}
            disabled={sending}
            min={0}
            max={100000}
            className="w-10 h-6 bg-slate-800 border border-slate-700 rounded px-1 text-[11px] text-slate-200 font-mono text-center focus:outline-none focus:border-emerald-500 disabled:opacity-50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />

          {/* Interval */}
          <span className="text-[10px] text-slate-500">Interval:</span>
          <input
            type="number"
            value={intervalMs}
            onChange={(e) => setIntervalMs(clampInterval(Number(e.target.value)))}
            onWheel={(e) => {
              e.preventDefault();
              setIntervalMs((cur) => {
                return clampInterval(cur + (e.deltaY < 0 ? wheelStep(cur) : -wheelStep(cur)));
              });
            }}
            disabled={sending}
            min={1}
            max={100000}
            className="w-11 h-6 bg-slate-800 border border-slate-700 rounded px-1 text-[11px] text-slate-200 font-mono text-center focus:outline-none focus:border-emerald-500 disabled:opacity-50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          <span className="text-[10px] text-slate-600">ms</span>

          {/* Send / Stop — fixed width prevents layout shift */}
          <button
            onClick={sending ? stopSend : startSend}
            disabled={!sending && (!canSend || !canSubmit)}
            className={`w-28 py-1 text-xs rounded transition-colors ${
              sending && isMulti
                ? 'bg-red-800 hover:bg-red-700 text-red-200'
                : 'bg-emerald-700 hover:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-100'
            }`}
          >
            {btnLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
