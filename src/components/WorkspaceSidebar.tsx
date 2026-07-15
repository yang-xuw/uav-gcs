import {
  Activity,
  FileArchive,
  FileChartColumn,
  FolderClock,
  History,
  Pencil,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  ScrollText,
  Settings,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import {
  deleteSessionRecovery,
  disconnectSession,
  removeSession,
  type SessionConfig,
} from '../services/SessionBridge';
import { isSessionArchiveConfig, openSessionArchivePath } from '../services/SessionArchive';
import { openDocumentPath } from '../services/openDocument';
import { useSessionStore } from '../store/useSessionStore';
import { useRecentDocumentsStore } from '../store/useRecentDocumentsStore';
import { useRecoveryStore } from '../store/useRecoveryStore';
import { requestConfirmation } from '../store/useConfirmDialogStore';
import { appendAppLog } from '../store/useAppLogStore';
import { showToast } from '../store/useToastStore';
import type { ToolView } from './ToolsWorkspace';
import OpenFileButton from './session/OpenFileButton';

export type WorkspaceSection = 'live' | 'logs' | 'tools';

interface Props {
  section: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  onCreate: () => void;
  onEdit: (sessionId: string) => void;
  activeTool: ToolView;
  firmwareFlashing: boolean;
  onSelectTool: (tool: Exclude<ToolView, 'overview'>) => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
}

const SECTIONS: Array<{
  id: WorkspaceSection;
  label: string;
  icon: typeof Radio;
}> = [
  { id: 'live', label: 'Live', icon: Radio },
  { id: 'logs', label: 'Logs', icon: FolderClock },
  { id: 'tools', label: 'Tools', icon: Wrench },
];

function sessionBelongsToSection(session: SessionConfig, section: WorkspaceSection): boolean {
  if (section === 'tools') return false;
  const isDocument = session.transport.kind === 'file';
  return section === 'logs' ? isDocument : !isDocument;
}

function statusColor(status: string | undefined): string {
  if (!status || status === 'idle') return 'bg-slate-600';
  if (status === 'connecting' || status === 'loading') return 'bg-amber-400';
  if (status === 'connected' || status === 'ready') return 'bg-emerald-400';
  if (status === 'disconnecting') return 'bg-amber-600';
  return 'bg-red-500';
}

function resourceMeta(session: SessionConfig): string {
  if (isSessionArchiveConfig(session)) return 'Session archive';
  switch (session.transport.kind) {
    case 'serial':
      return `${session.transport.port} · ${session.parser.id}`;
    case 'tcp-client':
      return `${session.transport.host}:${session.transport.port} · ${session.parser.id}`;
    case 'tcp-server':
      return `Server :${session.transport.port} · ${session.parser.id}`;
    case 'udp':
      return `UDP :${session.transport.localPort} · ${session.parser.id}`;
    case 'file':
      return `${session.parser.id.toUpperCase()} document`;
  }
}

function formatRecentTime(timestampMs: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(timestampMs);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function SectionRail({
  section,
  onSelectSection,
  firmwareFlashing,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSettings,
}: Pick<
  Props,
  | 'section'
  | 'onSelectSection'
  | 'firmwareFlashing'
  | 'sidebarCollapsed'
  | 'onToggleSidebar'
  | 'onOpenSettings'
>) {
  return (
    <nav className="flex w-[72px] shrink-0 flex-col items-center border-r border-slate-800 bg-slate-950 px-2 py-3">
      <div className="flex w-full flex-col gap-1">
        {SECTIONS.map((item) => {
          const Icon = item.icon;
          const selected = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSection(item.id)}
              aria-current={selected ? 'page' : undefined}
              className={`relative flex h-14 w-full flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium transition-colors ${
                selected
                  ? 'bg-slate-800 text-emerald-300'
                  : 'text-slate-500 hover:bg-slate-900 hover:text-slate-300'
              }`}
            >
              <Icon size={18} />
              {item.label}
              {item.id === 'tools' && firmwareFlashing && (
                <span
                  className="absolute right-2 top-2 h-2 w-2 animate-pulse rounded-full bg-amber-400"
                  title="Firmware flashing in progress"
                />
              )}
            </button>
          );
        })}
      </div>

      <div className="mt-auto flex w-full flex-col gap-1 border-t border-slate-800 pt-2">
        <button
          type="button"
          onClick={onToggleSidebar}
          className="flex h-10 w-full items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-900 hover:text-slate-300"
          title={sidebarCollapsed ? 'Expand resource sidebar' : 'Collapse resource sidebar'}
          aria-label={sidebarCollapsed ? 'Expand resource sidebar' : 'Collapse resource sidebar'}
        >
          {sidebarCollapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex h-10 w-full items-center justify-center rounded-lg text-slate-600 transition-colors hover:bg-slate-900 hover:text-slate-300"
          title="Settings"
          aria-label="Settings"
        >
          <Settings size={17} />
        </button>
      </div>
    </nav>
  );
}

export default function WorkspaceSidebar({
  section,
  onSelectSection,
  onCreate,
  onEdit,
  activeTool,
  firmwareFlashing,
  onSelectTool,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSettings,
}: Props) {
  const sessionsById = useSessionStore((state) => state.sessionsById);
  const sessionOrder = useSessionStore((state) => state.sessionOrder);
  const activeSessionId = useSessionStore((state) => state.activeSessionId);
  const sessionStatusById = useSessionStore((state) => state.sessionStatusById);
  const repeatSendActiveBySession = useSessionStore(
    (state) => state.repeatSendActiveBySession,
  );
  const setActiveSession = useSessionStore((state) => state.setActiveSession);
  const removeSessionDef = useSessionStore((state) => state.removeSessionDef);
  const recentDocuments = useRecentDocumentsStore((state) => state.documents);
  const removeRecentDocument = useRecentDocumentsStore((state) => state.removeDocument);
  const recoveryEntries = useRecoveryStore((state) => state.entries);
  const removeRecoveryEntry = useRecoveryStore((state) => state.removeEntry);

  const resources = sessionOrder
    .map((id) => sessionsById[id])
    .filter((session): session is SessionConfig => (
      Boolean(session) && sessionBelongsToSection(session, section)
    ));

  const handleRemove = async (session: SessionConfig) => {
    if (
      useSessionStore.getState().repeatSendActiveBySession[session.id]
      && !await requestConfirmation({
        title: 'Remove connection?',
        message: `A repeat send is running in ${session.name}. Removing this connection will stop the repeated transmission.`,
        confirmLabel: 'Remove Connection',
        tone: 'danger',
      })
    ) {
      return;
    }

    const isArchive = isSessionArchiveConfig(session);
    const status = sessionStatusById[session.id];
    const isBusy = status && status !== 'idle' && status !== 'error';
    try {
      if (!isArchive && isBusy) {
        await disconnectSession(session.id);
      }
      if (!isArchive) {
        await removeSession(session.id);
      }
      removeSessionDef(session.id);
      showToast({
        tone: 'success',
        title: session.transport.kind === 'file' ? 'Document closed' : 'Connection removed',
        message: session.name,
      });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      appendAppLog({ level: 'error', scope: `session:${session.id}`, message });
      showToast({ tone: 'error', title: 'Could not remove resource', message });
    }
  };

  const selectResource = async (sessionId: string) => {
    if (
      activeSessionId
      && activeSessionId !== sessionId
      && useSessionStore.getState().repeatSendActiveBySession[activeSessionId]
      && !await requestConfirmation({
        title: 'Switch sessions?',
        message: 'A repeat send is running in Console. Switching sessions will stop the repeated transmission.',
        confirmLabel: 'Switch Session',
        tone: 'warning',
      })
    ) {
      return;
    }
    setActiveSession(sessionId);
  };

  const openRecentDocument = async (path: string) => {
    try {
      const result = await openDocumentPath(path);
      showToast({
        tone: 'success',
        title: result.kind === 'ugs' ? 'Session archive opened' : `${result.kind.toUpperCase()} document opened`,
        message: result.name,
      });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      appendAppLog({ level: 'error', scope: 'file', message });
      showToast({ tone: 'error', title: 'Could not open recent document', message });
    }
  };

  const recoverSession = async (sessionId: string, path: string) => {
    try {
      const result = await openSessionArchivePath(path);
      await deleteSessionRecovery(sessionId);
      removeRecoveryEntry(sessionId);
      showToast({
        tone: 'success',
        title: 'Recovered session data',
        message: result.name,
      });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      appendAppLog({ level: 'error', scope: 'recovery', message });
      showToast({ tone: 'error', title: 'Could not recover session', message });
    }
  };

  const discardRecovery = async (sessionId: string) => {
    try {
      await deleteSessionRecovery(sessionId);
      removeRecoveryEntry(sessionId);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      showToast({ tone: 'error', title: 'Could not discard recovery', message });
    }
  };

  return (
    <aside className="flex h-full shrink-0 border-r border-slate-800 bg-slate-950">
      <SectionRail
        section={section}
        onSelectSection={onSelectSection}
        firmwareFlashing={firmwareFlashing}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onOpenSettings={onOpenSettings}
      />

      {!sidebarCollapsed && <div className="flex w-64 flex-col bg-slate-900/70">
        {section !== 'tools' && (
          <div className="border-b border-slate-800 p-3">
            {section === 'live' ? (
              <button
                type="button"
                onClick={onCreate}
                className="flex h-10 w-full items-center gap-2.5 rounded-lg border border-slate-700 bg-slate-800/70 px-3 text-[13px] font-medium text-slate-300 transition-colors hover:border-emerald-700 hover:bg-slate-800 hover:text-emerald-300"
                title="New connection"
              >
                <Plus size={15} className="text-emerald-400" />
                New Connection
              </button>
            ) : (
              <OpenFileButton
                label="Open Log or Archive"
                className="flex h-10 w-full items-center gap-2.5 rounded-lg border border-slate-700 bg-slate-800/70 px-3 text-[13px] font-medium text-slate-300 transition-colors hover:border-emerald-700 hover:bg-slate-800 hover:text-emerald-300"
              />
            )}
          </div>
        )}

        {section === 'tools' ? (
          <div className="flex flex-col gap-2 p-3">
            <button
              type="button"
              onClick={() => onSelectTool('firmware')}
              aria-current={activeTool === 'firmware' ? 'page' : undefined}
              className={`flex items-center gap-3 rounded-lg border px-3 py-3 text-left transition-colors ${
                activeTool === 'firmware'
                  ? 'border-amber-800 bg-amber-950/20 text-amber-100'
                  : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-amber-800 hover:bg-amber-950/20'
              }`}
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-950/40 text-amber-300">
                <Upload size={17} />
              </span>
              <span>
                <span className="block text-sm font-medium">Firmware Flash</span>
                <span className={`mt-0.5 block text-[11px] ${firmwareFlashing ? 'text-amber-400' : 'text-slate-500'}`}>
                  {firmwareFlashing ? 'Flashing in progress…' : 'PX4 bootloader utility'}
                </span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => onSelectTool('diagnostics')}
              aria-current={activeTool === 'diagnostics' ? 'page' : undefined}
              className={`flex items-center gap-3 rounded-lg border px-3 py-3 text-left transition-colors ${
                activeTool === 'diagnostics'
                  ? 'border-cyan-800 bg-cyan-950/20 text-cyan-100'
                  : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-cyan-800 hover:bg-cyan-950/20'
              }`}
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-950/40 text-cyan-300">
                <ScrollText size={17} />
              </span>
              <span>
                <span className="block text-sm font-medium">App Diagnostics</span>
                <span className="mt-0.5 block text-[11px] text-slate-500">Errors and runtime logs</span>
              </span>
            </button>
          </div>
        ) : (
          <div className="plot-scrollbar min-h-0 flex-1 overflow-y-auto">
            {resources.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-slate-600">
                  {section === 'live' ? <Activity size={18} /> : <FileChartColumn size={18} />}
                </div>
                <div className="mt-3 text-xs font-medium text-slate-400">
                  {section === 'live' ? 'No live connections' : 'No open documents'}
                </div>
                <div className="mt-1 text-[11px] leading-5 text-slate-600">
                  {section === 'live'
                    ? 'Create a connection to a vehicle or simulator.'
                    : 'Open a flight log or saved session archive.'}
                </div>
              </div>
            ) : (
              resources.map((session) => {
                const selected = activeSessionId === session.id;
                const status = sessionStatusById[session.id];
                const isFile = session.transport.kind === 'file';
                const isArchive = isSessionArchiveConfig(session);
                const repeatSendActive = Boolean(
                  repeatSendActiveBySession[session.id],
                );
                return (
                  <div
                    key={session.id}
                    className={`group relative border-b border-slate-800/70 transition-colors ${
                      selected ? 'bg-slate-800/90' : 'hover:bg-slate-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void selectResource(session.id)}
                      className={`flex w-full items-start gap-3 border-l-2 px-3 py-3 pr-16 text-left ${
                        selected ? 'border-l-emerald-400' : 'border-l-transparent'
                      }`}
                    >
                      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${statusColor(status)}`} />
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5">
                          {isArchive && <FileArchive size={12} className="shrink-0 text-cyan-500" />}
                          <span className="block truncate text-sm font-medium text-slate-200">
                            {session.name}
                          </span>
                        </span>
                        <span className={`mt-1 block truncate text-[11px] ${
                          repeatSendActive ? 'text-amber-400' : 'text-slate-500'
                        }`}>
                          {repeatSendActive ? 'Repeat send active…' : resourceMeta(session)}
                        </span>
                      </span>
                    </button>

                    <div className="absolute right-2 top-2.5 flex items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100">
                      {!isFile && (
                        <button
                          type="button"
                          onClick={() => onEdit(session.id)}
                          disabled={Boolean(status && !['idle', 'error'].includes(status))}
                          className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-700 hover:text-emerald-300 disabled:pointer-events-none disabled:opacity-30"
                          title="Edit connection"
                          aria-label={`Edit ${session.name}`}
                        >
                          <Pencil size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleRemove(session)}
                        className="flex h-7 w-7 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-red-950/50 hover:text-red-300"
                        title={isFile ? 'Close document' : 'Remove connection'}
                        aria-label={isFile ? `Close ${session.name}` : `Remove ${session.name}`}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                );
              })
            )}

            {section === 'logs' && recoveryEntries.length > 0 && (
              <div className="border-t border-amber-900/40 py-2">
                <div className="flex items-center gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-amber-500">
                  <History size={12} />
                  Crash recovery
                </div>
                {recoveryEntries.map((entry) => (
                  <div key={entry.sessionId} className="group relative px-2 py-0.5">
                    <button
                      type="button"
                      onClick={() => void recoverSession(entry.sessionId, entry.path)}
                      className="w-full rounded-md px-2 py-2 pr-9 text-left transition-colors hover:bg-amber-950/25"
                      title={entry.path}
                    >
                      <span className="block truncate text-xs font-medium text-amber-200">
                        Recover interrupted session
                      </span>
                      <span className="mt-0.5 block text-[10px] text-slate-500">
                        {formatRecentTime(entry.modifiedAtMs)} · {formatBytes(entry.sizeBytes)}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void discardRecovery(entry.sessionId)}
                      className="absolute right-3 top-2.5 flex h-7 w-7 items-center justify-center rounded-md text-slate-600 opacity-70 hover:bg-red-950/50 hover:text-red-300 group-hover:opacity-100"
                      title="Discard recovery snapshot"
                      aria-label="Discard recovery snapshot"
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {section === 'logs' && recentDocuments.length > 0 && (
              <div className="border-t border-slate-800 py-2">
                <div className="flex items-center gap-2 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <History size={12} />
                  Recent
                </div>
                {recentDocuments.map((document) => (
                  <div key={document.path} className="group relative px-2 py-0.5">
                    <button
                      type="button"
                      onClick={() => void openRecentDocument(document.path)}
                      className="w-full rounded-md px-2 py-2 pr-9 text-left transition-colors hover:bg-slate-800"
                      title={document.path}
                    >
                      <span className="block truncate text-xs font-medium text-slate-300">
                        {document.name}
                      </span>
                      <span className="mt-0.5 block text-[10px] text-slate-600">
                        {document.kind.toUpperCase()} · {formatRecentTime(document.lastOpenedAtMs)}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => removeRecentDocument(document.path)}
                      className="absolute right-3 top-2.5 flex h-7 w-7 items-center justify-center rounded-md text-slate-600 opacity-70 hover:bg-slate-700 hover:text-slate-300 group-hover:opacity-100"
                      title="Remove from Recent"
                      aria-label={`Remove ${document.name} from Recent`}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>}
    </aside>
  );
}
