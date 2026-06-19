import { useSessionStore } from '../../store/useSessionStore';
import { disconnectSession, connectSession } from '../../services/SessionBridge';

interface Props {
  sessionId: string;
  onEdit?: () => void;
}

export default function SessionToolbar({ sessionId, onEdit }: Props) {
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const statusMessage = useSessionStore((s) => s.sessionStatusMessageById[sessionId] ?? null);
  const config = useSessionStore((s) => s.sessionsById[sessionId]);
  const setWorkspaceError = useSessionStore((s) => s.setWorkspaceError);
  const setSessionStatusLocally = useSessionStore((s) => s.setSessionStatusLocally);

  const isFile = config?.transport.kind === 'file';
  const isConnected = status === 'connected' || status === 'ready';
  const isConnecting = status === 'connecting' || status === 'loading';
  const isBusy = isConnected || isConnecting || status === 'disconnecting';

  const handleConnect = async () => {
    setWorkspaceError(null);
    setSessionStatusLocally(sessionId, config?.transport.kind === 'file' ? 'loading' : 'connecting');
    try {
      await connectSession(sessionId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('Connect failed:', e);
      setSessionStatusLocally(sessionId, 'error');
      setWorkspaceError(`Connect failed: ${msg}`);
    }
  };

  const handleDisconnect = async () => {
    setWorkspaceError(null);
    setSessionStatusLocally(sessionId, 'disconnecting');
    try {
      await disconnectSession(sessionId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('Disconnect failed:', e);
      setSessionStatusLocally(sessionId, 'error');
      setWorkspaceError(`Disconnect failed: ${msg}`);
    }
  };

  if (!config) return null;

  const completenessLabel =
    status === 'ready' && statusMessage
      ? statusMessage === 'complete'
        ? 'COMPLETE'
        : 'PARTIAL'
      : null;

  return (
    <div className="flex items-center gap-3 px-3 py-1.5 bg-slate-900 border-b border-slate-800">
      {/* Session name */}
      <span className="text-sm font-medium text-slate-200">{config.name}</span>

      {/* Transport info */}
      <span className="text-[10px] text-slate-500 uppercase">
        {config.transport.kind}
      </span>

      {/* Parser */}
      <span className="text-[10px] text-slate-500 uppercase bg-slate-800 px-1.5 py-0.5 rounded">
        {config.parser.id}
      </span>

      {/* Status */}
      <span
        className={`text-[10px] px-1.5 py-0.5 rounded uppercase ${
          isConnected
            ? 'bg-emerald-900/40 text-emerald-400'
            : isConnecting
              ? 'bg-amber-900/40 text-amber-400'
              : status === 'disconnecting'
                ? 'bg-orange-900/40 text-orange-400'
                : status === 'error'
                  ? 'bg-red-900/40 text-red-400'
                  : 'bg-slate-800 text-slate-500'
        }`}
      >
        {status}
      </span>

      {/* Read-only badge for file sessions */}
      {isFile && (
        <span className="text-[10px] text-amber-500 bg-amber-900/30 px-1.5 py-0.5 rounded">
          READ-ONLY
        </span>
      )}

      {/* Completeness badge for file sessions */}
      {isFile && completenessLabel && (
        <span
          className={`text-[10px] px-1.5 py-0.5 rounded ${
            completenessLabel === 'COMPLETE'
              ? 'bg-emerald-900/30 text-emerald-400'
              : 'bg-amber-900/30 text-amber-400'
          }`}
        >
          {completenessLabel}
        </span>
      )}

      <div className="flex-1" />

      {/* Edit */}
      {onEdit && (
        <button
          onClick={onEdit}
          disabled={isBusy}
          title={isBusy ? 'Disconnect before editing' : 'Edit session'}
          className="px-2 py-1 text-[10px] text-slate-500 hover:text-emerald-400 disabled:text-slate-700 transition-colors"
        >
          Edit
        </button>
      )}

      {/* Connect / Disconnect — file sessions use Open/Close labels */}
      {isFile ? (
        isConnected ? (
          <button
            onClick={handleDisconnect}
            className="px-3 py-1 text-xs bg-red-800 hover:bg-red-700 text-red-200 rounded transition-colors"
          >
            Close
          </button>
        ) : (
          <button
            onClick={handleConnect}
            disabled={isConnecting}
            className="px-3 py-1 text-xs bg-emerald-800 hover:bg-emerald-700 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-200 rounded transition-colors"
          >
            {isConnecting ? 'Opening...' : 'Open'}
          </button>
        )
      ) : isConnected ? (
        <button
          onClick={handleDisconnect}
          className="px-3 py-1 text-xs bg-red-800 hover:bg-red-700 text-red-200 rounded transition-colors"
        >
          Disconnect
        </button>
      ) : (
        <button
          onClick={handleConnect}
          disabled={isConnecting}
          className="px-3 py-1 text-xs bg-emerald-800 hover:bg-emerald-700 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-200 rounded transition-colors"
        >
          {isConnecting ? 'Connecting...' : 'Connect'}
        </button>
      )}
    </div>
  );
}
