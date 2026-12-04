import {
  Activity,
  FileArchive,
  FileChartColumn,
  FolderClock,
  History,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Radio,
  ScrollText,
  SendHorizontal,
  Settings,
  Upload,
  Usb,
  Wrench,
  X,
} from 'lucide-react';
import { lazy, Suspense, useState, type MouseEvent } from 'react';
import { isPendingIncoming, lanUnreadCount } from '../models/lanTransfer';
import type { SessionConfig } from '../models/session';
import { isSessionArchiveConfig } from '../models/sessionSource';
import { openContextMenu } from '../services/contextMenu';
import { openDocumentContextMenu } from '../services/documentContextMenu';
import { openLanConversation } from '../services/lanTransfer';
import { openDocumentPath } from '../services/openDocument';
import { closeSession } from '../services/sessionActions';
import { parserLabel } from '../services/sessionLabels';
import { discardSessionRecovery, restoreSessionRecovery } from '../services/useSessionRecovery';
import { appendAppLog } from '../store/useAppLogStore';
import { requestConfirmation } from '../store/useConfirmDialogStore';
import { useLanTransferStore } from '../store/useLanTransferStore';
import { useRecentDocumentsStore } from '../store/useRecentDocumentsStore';
import { useRecoveryStore } from '../store/useRecoveryStore';
import { useSessionStore } from '../store/useSessionStore';
import { showToast } from '../store/useToastStore';
import type { LanSendRequest } from './lanTransfer/SendToComputerDialog';
import type { ToolView } from './ToolsWorkspace';
import OpenFileButton from './session/OpenFileButton';
import { formatRepeatSendProgress } from './session/repeatSendUi';
import ResizableSidebar from './ui/ResizableSidebar';

const SendToComputerDialog = lazy(() => import('./lanTransfer/SendToComputerDialog'));

export type WorkspaceSection = 'live' | 'logs' | 'tools';

interface Props {
  section: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  onCreate: () => void;
  onEdit: (sessionId: string) => void;
  activeTool: ToolView;
  firmwareFlashing: boolean;
  cdcFirmwareRunning: boolean;
  onSelectTool: (tool: Exclude<ToolView, 'overview'>) => void;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  onSidebarWidthChange: (width: number) => void;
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

function resourceMeta(session: SessionConfig, parser: string): string {
  if (isSessionArchiveConfig(session)) return 'Session archive';
  switch (session.transport.kind) {
    case 'serial':
      return `${session.transport.port} · ${parser}`;
    case 'tcp-client':
      return `${session.transport.host}:${session.transport.port} · ${parser}`;
    case 'tcp-server':
      return `Server :${session.transport.port} · ${parser}`;
    case 'udp':
      return `UDP :${session.transport.localPort} · ${parser}`;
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

interface SectionRailProps extends Pick<
  Props,
  | 'section'
  | 'onSelectSection'
  | 'firmwareFlashing'
  | 'sidebarCollapsed'
  | 'onToggleSidebar'
  | 'onOpenSettings'
> {
  lanRequests: number;
  repeatSendCount: number;
}

function SectionRail({
  section,
  onSelectSection,
  firmwareFlashing,
  lanRequests,
  repeatSendCount,
  sidebarCollapsed,
  onToggleSidebar,
  onOpenSettings,
}: SectionRailProps) {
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
              className={`relative flex h-14 w-full flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium transition-colors ${selected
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
              {item.id === 'tools' && lanRequests > 0 && (
                <span className="absolute right-2 bottom-2 h-2 w-2 rounded-full bg-cyan-400" title="New LAN messages or transfers" />
              )}
              {item.id === 'live' && repeatSendCount > 0 && (
                <span
                  className="absolute right-1.5 top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-2xs font-bold text-slate-950"
                  title={`${repeatSendCount} repeat transmission${repeatSendCount === 1 ? '' : 's'} running`}
                >
                  {repeatSendCount}
                </span>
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
  cdcFirmwareRunning,
  onSelectTool,
  sidebarCollapsed,
  sidebarWidth,
  onSidebarWidthChange,
  onToggleSidebar,
  onOpenSettings,
}: Props) {
  const lanPending = useLanTransferStore(state => state.status?.transfers.filter(isPendingIncoming).length ?? 0);
  const lanUnread = useLanTransferStore(state => lanUnreadCount(state.status));
  const lanRequests = lanPending + lanUnread;
  const sessionsById = useSessionStore((state) => state.sessionsById);
  const sessionOrder = useSessionStore((state) => state.sessionOrder);
  const parserDescriptors = useSessionStore((state) => state.parserDescriptors);
  const activeSessionId = useSessionStore((state) => state.activeSessionId);
  const sessionStatusById = useSessionStore((state) => state.sessionStatusById);
  const repeatSendBySession = useSessionStore(
    (state) => state.repeatSendBySession,
  );
  const setActiveSession = useSessionStore((state) => state.setActiveSession);
  const recentDocuments = useRecentDocumentsStore((state) => state.documents);
  const removeRecentDocument = useRecentDocumentsStore((state) => state.removeDocument);
  const recoveryEntries = useRecoveryStore((state) => state.entries);
  const [sendRequest, setSendRequest] = useState<LanSendRequest | null>(null);

  const resources = sessionOrder
    .map((id) => sessionsById[id])
    .filter((session): session is SessionConfig => (
      Boolean(session) && sessionBelongsToSection(session, section)
    ));
  const repeatSendCount = Object.keys(repeatSendBySession).length;

  const handleRemove = async (session: SessionConfig) => {
    if (
      useSessionStore.getState().repeatSendBySession[session.id]
      && !await requestConfirmation({
        title: 'Remove connection?',
        message: `A repeat transmission is running in ${session.name}. Removing this connection will stop it.`,
        confirmLabel: 'Remove Connection',
        tone: 'danger',
      })
    ) {
      return;
    }

    try {
      await closeSession(session.id);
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

  // Documents are sent as they are on disk; a live connection is sent as a snapshot of its data.
  const openResourceMenu = (event: MouseEvent<HTMLElement>, session: SessionConfig) => {
    if (session.transport.kind === 'file') {
      const { path } = session.transport;
      openDocumentContextMenu(event, path, () => setSendRequest({ kind: 'file', name: session.name, path }));
      return;
    }
    openContextMenu(event, event.currentTarget, [{
      id: 'send-snapshot',
      label: 'Send snapshot to computer…',
      action: () => setSendRequest({ kind: 'snapshot', name: session.name, sessionId: session.id }),
    }]);
  };

  const selectResource = (sessionId: string) => {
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

  const recoverSession = async (sessionId: string) => {
    try {
      const result = await restoreSessionRecovery(sessionId);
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
      await discardSessionRecovery(sessionId);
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
        firmwareFlashing={firmwareFlashing || cdcFirmwareRunning}
        lanRequests={lanRequests}
        repeatSendCount={repeatSendCount}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={onToggleSidebar}
        onOpenSettings={onOpenSettings}
      />

      {!sidebarCollapsed && <ResizableSidebar width={sidebarWidth} onWidthChange={onSidebarWidthChange}>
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
          <div className="plot-scrollbar min-h-0 flex-1 overflow-y-auto">
            {[
              { id: 'firmware' as const, title: 'PX4 Firmware Flash', icon: Upload,
                detail: firmwareFlashing ? 'Task in progress…' : 'PX4 bootloader · .bin', active: firmwareFlashing },
              { id: 'cdc-firmware' as const, title: 'CDC Firmware Update', icon: Usb,
                detail: cdcFirmwareRunning ? 'Task in progress…' : 'USB CDC · .pkg', active: cdcFirmwareRunning },
              { id: 'lan-transfer' as const, title: 'LAN Transfer', icon: Network,
                detail: lanUnread > 0 ? `${lanUnread} unread`
                  : lanPending > 0 ? `${lanPending} ${lanPending === 1 ? 'transfer' : 'transfers'} awaiting approval`
                    : 'Messages, files and folders',
                active: lanRequests > 0 },
              { id: 'diagnostics' as const, title: 'App Diagnostics', icon: ScrollText,
                detail: 'Errors and runtime logs', active: false },
            ].map(tool => {
              const selected = activeTool === tool.id;
              // Same row grammar as the Live and Logs resource lists.
              return <div key={tool.id} className={`border-b border-slate-800/70 transition-colors ${selected ? 'bg-slate-800/90' : 'hover:bg-slate-900'}`}>
                <button
                  type="button"
                  onClick={() => onSelectTool(tool.id)}
                  aria-current={selected ? 'page' : undefined}
                  className={`flex h-16 w-full items-center gap-3 border-l-2 px-3 text-left ${selected ? 'border-l-emerald-400' : 'border-l-transparent'}`}
                >
                  <tool.icon size={16} className={`shrink-0 ${selected ? 'text-slate-200' : 'text-slate-500'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-slate-200">{tool.title}</span>
                    <span className={`mt-0.5 block truncate text-xs ${tool.active ? 'text-amber-400' : 'text-slate-500'}`}>{tool.detail}</span>
                  </span>
                </button>
              </div>;
            })}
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
                <div className="mt-1 text-xs leading-5 text-slate-600">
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
                const repeatSend = repeatSendBySession[session.id] ?? null;
                return (
                  <div
                    key={session.id}
                    onContextMenu={event => openResourceMenu(event, session)}
                    className={`group relative border-b border-slate-800/70 transition-colors ${selected ? 'bg-slate-800/90' : 'hover:bg-slate-900'
                      }`}
                  >
                    <button
                      type="button"
                      onClick={() => void selectResource(session.id)}
                      className={`flex h-16 w-full items-center gap-3 border-l-2 px-3 pr-16 text-left ${selected ? 'border-l-emerald-400' : 'border-l-transparent'
                        }`}
                    >
                      <span className={`h-2 w-2 shrink-0 rounded-full ${statusColor(status)}`} />
                      <span className="min-w-0 flex-1">
                        <span className="flex h-5 min-w-0 items-center gap-1.5">
                          {isArchive && <FileArchive size={12} className="shrink-0 text-cyan-500" />}
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-200">
                            {session.name}
                          </span>
                          {repeatSend && (
                            <span
                              className="inline-flex h-4 shrink-0 items-center gap-1 rounded bg-amber-950/60 px-1.5 text-2xs font-semibold leading-none uppercase tracking-wide text-amber-300"
                              title={`Repeat transmission is running: ${formatRepeatSendProgress(repeatSend)}`}
                            >
                              <SendHorizontal size={10} />
                              TX
                            </span>
                          )}
                        </span>
                        <span className={`mt-0.5 block h-4 truncate text-xs leading-4 ${repeatSend ? 'text-amber-400' : 'text-slate-500'
                          }`}>
                          {repeatSend
                            ? `Sending ${formatRepeatSendProgress(repeatSend)}`
                            : resourceMeta(session, parserLabel(parserDescriptors, session.parser.id))}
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
                <div className="flex items-center gap-2 px-3 py-2 text-xs font-semibold uppercase tracking-wider text-amber-500">
                  <History size={12} />
                  Crash recovery
                </div>
                {recoveryEntries.map((entry) => (
                  <div key={entry.sessionId} className="group relative px-2 py-0.5"
                    onContextMenu={event => openDocumentContextMenu(event, entry.path)}>
                    <button
                      type="button"
                      onClick={() => void recoverSession(entry.sessionId)}
                      className="w-full rounded-md px-2 py-2 pr-9 text-left transition-colors hover:bg-amber-950/25"
                      title={entry.path}
                    >
                      <span className="block truncate text-xs font-medium text-amber-200">
                        Recover interrupted session
                      </span>
                      <span className="mt-0.5 block text-xs text-slate-500">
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
                <div className="flex items-center gap-2 px-3 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <History size={12} />
                  Recent
                </div>
                {recentDocuments.map((document) => (
                  <div key={document.path} className="group relative px-2 py-0.5"
                    onContextMenu={event => openDocumentContextMenu(event, document.path,
                      () => setSendRequest({ kind: 'file', name: document.name, path: document.path }))}>
                    <button
                      type="button"
                      onClick={() => void openRecentDocument(document.path)}
                      className="w-full rounded-md px-2 py-2 pr-9 text-left transition-colors hover:bg-slate-800"
                      title={document.path}
                    >
                      <span className="block truncate text-xs font-medium text-slate-300">
                        {document.name}
                      </span>
                      <span className="mt-0.5 block text-xs text-slate-600">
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
      </ResizableSidebar>}
      {sendRequest && <Suspense fallback={null}>
        <SendToComputerDialog request={sendRequest} onClose={() => setSendRequest(null)}
          onOpenConversation={contactId => { openLanConversation(contactId); onSelectTool('lan-transfer'); }}
          onOpenLanTransfer={() => { setSendRequest(null); onSelectTool('lan-transfer'); }} />
      </Suspense>}
    </aside>
  );
}
