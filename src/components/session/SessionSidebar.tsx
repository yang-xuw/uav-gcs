import type { SessionConfig } from '../../services/SessionBridge';
import { useSessionStore } from '../../store/useSessionStore';

interface Props {
  onCreate: () => void;
}

export default function SessionSidebar({ onCreate }: Props) {
  const sessionsById = useSessionStore((s) => s.sessionsById);
  const sessionOrder = useSessionStore((s) => s.sessionOrder);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const sessionStatusById = useSessionStore((s) => s.sessionStatusById);
  const setActiveSession = useSessionStore((s) => s.setActiveSession);
  const removeSessionDef = useSessionStore((s) => s.removeSessionDef);

  const sessions = sessionOrder
    .map((id) => sessionsById[id])
    .filter(Boolean) as SessionConfig[];

  const handleSelect = (id: string) => {
    setActiveSession(id);
  };

  const handleRemove = async (id: string) => {
    const { disconnectSession } = await import('../../services/SessionBridge');
    const status = sessionStatusById[id];
    if (status && status !== 'idle' && status !== 'error') {
      try {
        await disconnectSession(id);
      } catch {
        // ignore disconnect errors on removal
      }
    }
    removeSessionDef(id);
  };

  const statusColor = (id: string): string => {
    const s = sessionStatusById[id];
    if (!s || s === 'idle') return 'bg-slate-600';
    if (s === 'connecting' || s === 'loading') return 'bg-amber-500';
    if (s === 'connected' || s === 'ready') return 'bg-emerald-500';
    if (s === 'disconnecting') return 'bg-orange-500';
    return 'bg-red-500';
  };

  const transportKindName = (s: SessionConfig): string => {
    switch (s.transport.kind) {
      case 'serial':
        return `COM ${s.transport.port}`;
      case 'tcp-client':
        return `TCP ${s.transport.host}:${s.transport.port}`;
      case 'udp':
        return `UDP ${s.transport.localPort}`;
      case 'file':
        return 'FILE';
    }
  };

  return (
    <div className="flex flex-col h-full bg-slate-950 border-r border-slate-800 select-none">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800">
        <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
          Sessions
        </span>
        <button
          onClick={onCreate}
          className="text-emerald-400 hover:text-emerald-300 text-lg leading-none px-1"
          title="Create session"
        >
          +
        </button>
      </div>

      {/* Session list */}
      <div className="flex-1 overflow-y-auto [&::-webkit-scrollbar]:hidden">
        {sessions.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-slate-600">
            No sessions.
            <br />
            Click + to create one.
          </div>
        ) : (
          sessions.map((s) => {
            const isActive = s.id === activeSessionId;
            return (
              <div
                key={s.id}
                onClick={() => handleSelect(s.id)}
                className={`px-3 py-2 cursor-pointer border-b border-slate-800/50 text-xs transition-colors ${
                  isActive
                    ? 'bg-slate-800 text-slate-200 border-l-2 border-l-emerald-400'
                    : 'hover:bg-slate-900 text-slate-400'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${statusColor(s.id)}`} />
                  <span className="truncate font-medium text-slate-300">{s.name}</span>
                </div>
                <div className="mt-0.5 ml-4 text-[10px] text-slate-500 flex items-center gap-2">
                  <span>{transportKindName(s)}</span>
                  <span>·</span>
                  <span className="uppercase">{s.parser.id}</span>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemove(s.id);
                  }}
                  className="mt-1 ml-4 text-[10px] text-slate-600 hover:text-red-400 transition-colors"
                  title="Remove session"
                >
                  Remove
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
