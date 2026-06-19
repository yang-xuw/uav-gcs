import { useEffect, useState } from 'react';
import { useSessionStore } from '../../store/useSessionStore';
import { sendSessionText, sendSessionHex } from '../../services/SessionBridge';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export default function SendPanel({ sessionId }: Props) {
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const config = useSessionStore((s) => s.sessionsById[sessionId] ?? null);

  const [mode, setMode] = useState<'text' | 'hex'>('text');
  const [textDraft, setTextDraft] = useState('');
  const [hexDraft, setHexDraft] = useState('');
  const [lineEnding, setLineEnding] = useState<'none' | 'lf' | 'crlf'>('none');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset local state when session changes.
  useEffect(() => {
    setMode('text');
    setTextDraft('');
    setHexDraft('');
    setLineEnding('none');
    setSending(false);
    setError(null);
  }, [sessionId]);

  const isFile = config?.transport.kind === 'file';
  const isConnected = status === 'connected' || status === 'ready';
  const canSend = isConnected && !isFile && !sending;

  // -- Text validation --
  const textValid = textDraft.length > 0 || lineEnding !== 'none';

  // -- Hex validation --
  const normalizedHex = hexDraft.replace(/[\s\r\n\t]/g, '');
  const hexEmpty = normalizedHex.length === 0;
  const hexOdd = normalizedHex.length % 2 !== 0;
  const hexInvalid = /[^0-9a-fA-F]/.test(normalizedHex);
  const hexValid = !hexEmpty && !hexOdd && !hexInvalid;

  // -- Text send --
  const handleTextSend = async () => {
    if (!canSend || !textValid) return;
    let payload = textDraft;
    if (lineEnding === 'lf') payload += '\n';
    else if (lineEnding === 'crlf') payload += '\r\n';

    setSending(true);
    setError(null);
    try {
      await sendSessionText(sessionId, payload);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  // -- Hex send --
  const handleHexSend = async () => {
    if (!canSend || !hexValid) return;
    setSending(true);
    setError(null);
    try {
      await sendSessionHex(sessionId, normalizedHex);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col h-full bg-slate-950">
      {/* Toolbar */}
      <div className="flex items-center gap-3 px-3 py-1.5 bg-slate-900 border-b border-slate-800 text-xs">
        {/* Mode switch */}
        <div className="flex gap-0.5">
          {(['text', 'hex'] as const).map((m) => (
            <button
              key={m}
              onClick={() => { setMode(m); setError(null); }}
              className={`px-2 py-0.5 text-[10px] rounded uppercase ${
                mode === m
                  ? 'bg-emerald-900/40 text-emerald-300'
                  : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              {m}
            </button>
          ))}
        </div>

        {/* Status hint */}
        <div className="flex-1" />
        {isFile && (
          <span className="text-[10px] text-amber-500">Read-only (file transport)</span>
        )}
        {!isConnected && !isFile && (
          <span className="text-[10px] text-slate-600">Connect to send</span>
        )}
        {isConnected && !isFile && (
          <span className="text-[10px] text-emerald-600">Ready to send</span>
        )}
      </div>

      {/* Input area */}
      <div className="flex-1 flex flex-col p-3 gap-2">
        {/* Error */}
        {error && (
          <div className="bg-red-900/40 border border-red-700 rounded px-3 py-1.5 text-xs text-red-300">
            {error}
          </div>
        )}

        {mode === 'text' ? (
          <>
            <textarea
              value={textDraft}
              onChange={(e) => { setTextDraft(e.target.value); setError(null); }}
              placeholder="Type payload to send..."
              className="flex-1 bg-slate-800 border border-slate-700 rounded px-3 py-2 text-sm text-slate-200 font-mono resize-none focus:outline-none focus:border-emerald-500"
              disabled={!canSend}
            />

            {/* Line ending */}
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-slate-500">Line ending:</span>
              <div className="flex gap-0.5">
                {(['none', 'lf', 'crlf'] as const).map((le) => (
                  <button
                    key={le}
                    onClick={() => setLineEnding(le)}
                    className={`px-2 py-0.5 text-[10px] rounded uppercase ${
                      lineEnding === le
                        ? 'bg-slate-700 text-slate-200'
                        : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    {le === 'none' ? 'None' : le.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            {!textValid && (
              <span className="text-[10px] text-slate-600">Payload is empty (line ending only is valid)</span>
            )}

            <button
              onClick={handleTextSend}
              disabled={!canSend || !textValid}
              className="self-end px-4 py-1.5 text-xs bg-emerald-700 hover:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-100 rounded transition-colors"
            >
              {sending ? 'Sending...' : 'Send'}
            </button>
          </>
        ) : (
          <>
            <textarea
              value={hexDraft}
              onChange={(e) => { setHexDraft(e.target.value); setError(null); }}
              placeholder="Hex payload (e.g. 0A 1B 2C)"
              className="flex-1 bg-slate-800 border border-slate-700 rounded px-3 py-2 text-sm text-slate-200 font-mono resize-none focus:outline-none focus:border-emerald-500"
              disabled={!canSend}
            />

            {/* Validation hints */}
            <div className="text-[10px] space-y-0.5">
              <span className="text-slate-500">
                Whitespace ignored. Uppercase or lowercase ok.
              </span>
              {hexDraft.length > 0 && !hexEmpty && hexOdd && (
                <span className="block text-amber-500">Odd number of hex chars</span>
              )}
              {hexDraft.length > 0 && hexInvalid && (
                <span className="block text-red-500">Contains non-hex characters</span>
              )}
              {hexDraft.length > 0 && hexEmpty && (
                <span className="block text-slate-600">Payload is empty</span>
              )}
            </div>

            <button
              onClick={handleHexSend}
              disabled={!canSend || !hexValid}
              className="self-end px-4 py-1.5 text-xs bg-emerald-700 hover:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-100 rounded transition-colors"
            >
              {sending ? 'Sending...' : 'Send'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
