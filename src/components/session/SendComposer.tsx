import { useRef, useState } from 'react';
import { consumeSessionDraft, sessionDraft, useDeviceHandoffStore } from '../../services/automation/deviceHandoffs';
import { requireLiveSession } from '../../services/automation/deviceTarget';
import { consolePayloadBytes, nextRepeatRunId, normalizeConsoleHex } from '../../services/consoleTransmission';
import {
  sendSessionBytes,
  startSessionRepeatSend,
  stopSessionRepeatSend,
} from '../../services/SessionBridge';
import { useSessionStore } from '../../store/useSessionStore';
import OperatorDraftReview from './shared/OperatorDraftReview';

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
  const generation = useSessionStore((s) => s.sessionGenerationById[sessionId] ?? 0);
  const draft = useDeviceHandoffStore(state => sessionDraft(state, 'raw', sessionId, generation));
  const repeatSend = useSessionStore((s) => s.repeatSendBySession[sessionId] ?? null);
  const setSessionWorkspaceError = useSessionStore((s) => s.setSessionWorkspaceError);

  const [mode, setMode] = useState<'text' | 'hex'>('text');
  const [textDraft, setTextDraft] = useState('');
  const [hexDraft, setHexDraft] = useState('');
  const [lineEnding, setLineEnding] = useState<'none' | 'lf' | 'crlf'>('none');
  const [repeatCount, setRepeatCount] = useState(1);
  const [intervalMs, setIntervalMs] = useState(100);
  const [oneShotSending, setOneShotSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftGeneration, setDraftGeneration] = useState<number | null>(null);

  const runIdRef = useRef(0);
  const oneShotSendingRef = useRef(false);
  const repeatStartPendingRef = useRef(false);

  const isFile = config?.transport.kind === 'file';
  const isConnected = status === 'connected' || status === 'ready';
  const repeatSending = repeatSend !== null;
  const sending = oneShotSending || repeatSending;
  const canSend = isConnected && !isFile && !sending;

  // Text validation
  const textValid = textDraft.length > 0 || lineEnding !== 'none';

  // Hex validation.
  const normalizedHex = normalizeConsoleHex(hexDraft);
  const hexEmpty = normalizedHex.length === 0;
  const hexOdd = normalizedHex.length % 2 !== 0;
  const hexInvalid = /[^0-9a-fA-F]/.test(normalizedHex);
  const hexValid = (!hexEmpty || lineEnding !== 'none') && !hexOdd && !hexInvalid;

  const staleDraft = draftGeneration !== null && draftGeneration !== generation;
  const canSubmit = !staleDraft && ((mode === 'text' && textValid) || (mode === 'hex' && hexValid));

  const loadDraft = () => {
    if (!draft || sending || oneShotSendingRef.current || repeatStartPendingRef.current) return;
    try {
      requireLiveSession(draft.identity);
      if (!consumeSessionDraft(draft)) return;
      setMode(draft.mode);
      setTextDraft(draft.mode === 'text' ? draft.payload : '');
      setHexDraft(draft.mode === 'hex' ? draft.payload : '');
      setLineEnding(draft.ending);
      setRepeatCount(draft.repeatCount);
      setIntervalMs(draft.intervalMs);
      setDraftGeneration(draft.identity.generation);
      setError(null);
    } catch (error) {
      setError(String(error));
    }
  };

  const clearDraft = () => {
    setTextDraft('');
    setHexDraft('');
    setLineEnding('none');
    setRepeatCount(1);
    setIntervalMs(100);
    setDraftGeneration(null);
  };

  // --- Start repeat send ---

  const isInfinite = repeatCount === 0;
  const isMulti = repeatCount > 1 || isInfinite;

  const startSend = async () => {
    if (
      !canSend
      || !canSubmit
      || oneShotSendingRef.current
      || repeatStartPendingRef.current
    ) {
      return;
    }
    if (draftGeneration !== null) {
      try {
        requireLiveSession({ sessionId, generation: draftGeneration });
      } catch (error) {
        setError(String(error));
        return;
      }
    }

    const interval = Math.max(1, Math.min(intervalMs, 100000));
    const runId = nextRepeatRunId();
    const payloadBytes = consolePayloadBytes(mode, mode === 'hex' ? hexDraft : textDraft, lineEnding);

    runIdRef.current = runId;
    setError(null);

    if (!isMulti) {
      oneShotSendingRef.current = true;
      setOneShotSending(true);
      try {
        await sendSessionBytes(sessionId, payloadBytes, draftGeneration ?? undefined);
      } catch (e) {
        if (runIdRef.current === runId) {
          setError(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (runIdRef.current === runId) {
          oneShotSendingRef.current = false;
          setOneShotSending(false);
        }
      }
      return;
    }

    const totalCount = isInfinite
      ? undefined
      : Math.max(1, Math.min(repeatCount, 100000));
    repeatStartPendingRef.current = true;
    try {
      await startSessionRepeatSend(
        sessionId,
        payloadBytes,
        totalCount ?? 0,
        interval,
        runId,
        draftGeneration ?? undefined,
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (draftGeneration !== null && useSessionStore.getState().sessionGenerationById[sessionId] !== draftGeneration) return;
      setError(message);
    } finally {
      repeatStartPendingRef.current = false;
    }
  };

  const stopSend = () => {
    if (!repeatSend) return;
    void stopSessionRepeatSend(sessionId, repeatSend.runId).catch((e) => {
      const message = e instanceof Error ? e.message : String(e);
      setSessionWorkspaceError(sessionId, `Could not stop repeat transmission: ${message}`);
    });
  };

  // --- Clamp helpers: 0 = infinite ---

  const clampCount = (v: number) => Math.max(0, Math.min(v, 100000));
  const clampInterval = (v: number) => Math.max(1, Math.min(v, 100000));

  const wheelStep = (v: number) => {
    const value = Math.abs(Math.trunc(v));
    if (value < 10) return 1;
    return 10 ** Math.floor(Math.log10(value));
  };

  // --- Button label ---

  const btnLabel = repeatSend
    ? repeatSend.totalCount === undefined
      ? `Stop (${repeatSend.sentCount.toLocaleString()} / ∞)`
      : `Stop (${repeatSend.sentCount.toLocaleString()} / ${repeatSend.totalCount.toLocaleString()})`
    : oneShotSending
      ? 'Sending...'
      : repeatCount === 0 ? 'Send ∞'
        : repeatCount > 1 ? `Send x${repeatCount}`
          : 'Send';

  return (
    <div className="flex flex-col bg-slate-950">
      {draft && <OperatorDraftReview clientName={draft.clientName} action="Load draft" onApply={loadDraft} disabled={sending}
        detail={`${draft.mode.toUpperCase()} · ${draft.ending.toUpperCase()} · ${draft.repeatCount || '∞'} send(s) · ${draft.intervalMs} ms`}
        text={JSON.stringify(draft.payload)} onDismiss={() => consumeSessionDraft(draft)} />}
      {staleDraft && <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2 text-xs text-amber-400">
        <span>The staged transmission belongs to an earlier connection.</span>
        <button type="button" onClick={clearDraft} className="underline">Clear draft</button>
      </div>}
      {/* Composer toolbar */}
      <div className="flex items-center gap-2 px-3 py-1 border-b border-slate-800 bg-slate-900 text-xs">
        <div className="flex h-6 items-center overflow-hidden rounded border border-slate-700 bg-slate-950">
          <button
            type="button"
            onClick={() => { setMode('text'); setError(null); }}
            aria-pressed={mode === 'text'}
            className={`w-9 h-full text-xs transition-colors ${mode === 'text' ? 'bg-emerald-900/40 text-emerald-300' : 'text-slate-500 hover:text-slate-300'
              }`}
          >
            Text
          </button>
          <button
            type="button"
            onClick={() => { setMode('hex'); setError(null); }}
            aria-pressed={mode === 'hex'}
            className={`w-9 h-full text-xs border-l border-slate-700 transition-colors ${mode === 'hex' ? 'bg-emerald-900/40 text-emerald-300' : 'text-slate-500 hover:text-slate-300'
              }`}
          >
            Hex
          </button>
        </div>

        <div className="flex-1" />

        <span className="w-32 text-right text-xs">
          {isFile ? (
            <span className="text-amber-500">Read-only (file)</span>
          ) : repeatSend ? (
            <span className="text-amber-400">Sending in background</span>
          ) : oneShotSending ? (
            <span className="text-cyan-500">Sending...</span>
          ) : !isConnected ? (
            <span className="text-slate-600">Connect to send</span>
          ) : (
            <span className="text-emerald-600">Ready to send</span>
          )}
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
          className="plot-scrollbar h-20 resize-none rounded border border-slate-700 bg-slate-800 px-3 py-2 font-mono text-sm text-slate-200 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
          disabled={!canSend}
        />

        {/* Validation hints */}
        <div className="h-4 text-xs">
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
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">Ending:</span>
          <select
            value={lineEnding}
            onChange={(e) => setLineEnding(e.target.value as 'none' | 'lf' | 'crlf')}
            disabled={sending}
            className="h-6 rounded border border-slate-700 bg-slate-800 px-1 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none disabled:opacity-50"
          >
            <option value="none">NONE</option>
            <option value="lf">LF</option>
            <option value="crlf">CRLF</option>
          </select>

          <div className="flex-1" />

          {/* Repeat count */}
          <span className="text-xs text-slate-500">Count:</span>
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
            className="w-10 h-6 bg-slate-800 border border-slate-700 rounded px-1 text-xs text-slate-200 font-mono text-center focus:outline-none focus:border-emerald-500 disabled:opacity-50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />

          {/* Interval */}
          <span className="text-xs text-slate-500">Interval:</span>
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
            className="w-11 h-6 bg-slate-800 border border-slate-700 rounded px-1 text-xs text-slate-200 font-mono text-center focus:outline-none focus:border-emerald-500 disabled:opacity-50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
          <span className="text-xs text-slate-600">ms</span>

          {/* Send / Stop — fixed width prevents layout shift */}
          <button
            onClick={event => {
              if (repeatSending) stopSend();
              else if (draftGeneration === null || event.nativeEvent.isTrusted) void startSend();
            }}
            disabled={oneShotSending || (!repeatSending && (!canSend || !canSubmit))}
            className={`w-36 py-1 text-xs rounded transition-colors ${repeatSending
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
