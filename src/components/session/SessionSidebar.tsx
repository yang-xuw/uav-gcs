import { Plus, Upload } from 'lucide-react';
import { useState } from 'react';
import {
  disconnectSession,
  removeSession,
  type SessionConfig,
} from '../../services/SessionBridge';
import { isSessionArchiveConfig } from '../../services/SessionArchive';
import { useSessionStore } from '../../store/useSessionStore';
import OpenHlogButton from './OpenHlogButton';
import OpenSessionArchiveButton from './OpenSessionArchiveButton';

interface Props {
  onCreate: () => void;
  onEdit: (sessionId: string) => void;
  onOpenBootloader: () => void;
}

export default function SessionSidebar({ onCreate, onEdit, onOpenBootloader }: Props) {
  const sessionsById = useSessionStore((s) => s.sessionsById);
  const sessionOrder = useSessionStore((s) => s.sessionOrder);
  const activeSessionId = useSessionStore((s) => s.activeSessionId);
  const sessionStatusById = useSessionStore((s) => s.sessionStatusById);
  const setActiveSession = useSessionStore((s) => s.setActiveSession);
  const removeSessionDef = useSessionStore((s) => s.removeSessionDef);

  const [error, setError] = useState<string | null>(null);

  const sessions = sessionOrder
    .map((id) => sessionsById[id])
    .filter(Boolean) as SessionConfig[];

  const handleSelect = (id: string) => {
    setActiveSession(id);
  };

  const handleRemove = async (id: string) => {
    setError(null);
    const config = sessionsById[id];
    const isArchive = config ? isSessionArchiveConfig(config) : false;
    const status = sessionStatusById[id];
    if (!isArchive && status && status !== 'idle' && status !== 'error') {
      try {
        await disconnectSession(id);
      } catch {
        // continue to removal even if disconnect fails
      }
    }
    try {
      if (!isArchive) {
        await removeSession(id);
      }
      removeSessionDef(id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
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
    if (isSessionArchiveConfig(s)) return 'ARCHIVE';
    switch (s.transport.kind) {
      case 'serial':
        return `COM ${s.transport.port}`;
      case 'tcp-client':
        return `TCP ${s.transport.host}:${s.transport.port}`;
      case 'tcp-server':
        return `TCP Server ${s.transport.port}`;
      case 'udp':
        return `UDP ${s.transport.localPort}`;
      case 'file':
        return 'FILE';
    }
  };

  return (
    <div className="flex flex-col h-full bg-slate-950 border-r border-slate-800 select-none">
      <div className="border-b border-slate-800 p-2">
        <button
          type="button"
          onClick={onCreate}
          className="group flex w-full items-center justify-between rounded-md border border-transparent px-3 py-2 text-left transition-colors hover:border-slate-800 hover:bg-slate-900"
          title="Create session"
        >
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 group-hover:hidden">
            Sessions
          </span>
          <span className="hidden text-xs font-semibold uppercase tracking-wider text-emerald-300 group-hover:inline">
            New Session
          </span>
          <Plus size={15} className="text-emerald-400 transition-colors group-hover:text-emerald-300" />
        </button>
      </div>

      {error && (
        <div className="mx-2 mt-2 bg-red-900/40 border border-red-700 rounded px-2 py-1 text-[10px] text-red-300 flex items-center justify-between">
          <span className="truncate">{error}</span>
          <button onClick={() => setError(null)} className="ml-1 text-red-400 hover:text-red-200 shrink-0">
            ×
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto [&::-webkit-scrollbar]:hidden">
        {sessions.length > 0 && (
          sessions.map((s) => {
            const isActive = s.id === activeSessionId;
            const status = sessionStatusById[s.id];
            const isArchive = isSessionArchiveConfig(s);
            const isBusy =
              status === 'connected' ||
              status === 'ready' ||
              status === 'connecting' ||
              status === 'loading' ||
              status === 'disconnecting';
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
                <div className="mt-1 ml-4 flex gap-3">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onEdit(s.id);
                    }}
                    disabled={isBusy || isArchive}
                    title={
                      isArchive
                        ? 'Archive sessions are read-only'
                        : isBusy
                          ? 'Disconnect before editing'
                          : 'Edit session'
                    }
                    className="text-[10px] text-slate-500 hover:text-emerald-400 disabled:text-slate-700 transition-colors"
                  >
                    Edit
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemove(s.id);
                    }}
                    className="text-[10px] text-slate-600 hover:text-red-400 transition-colors"
                    title="Remove session"
                  >
                    Remove
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="border-t border-slate-800 p-2">
        <div className="flex flex-col gap-1">
          <button
            type="button"
            onClick={onOpenBootloader}
            className="flex h-9 w-full items-center gap-2 rounded-md border border-slate-800 px-3 text-xs text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-900 hover:text-amber-300"
            title="Open firmware flash tools"
          >
            <Upload size={14} />
            Flash
          </button>

          <OpenHlogButton />
          <OpenSessionArchiveButton />
        </div>
      </div>
    </div>
  );
}
