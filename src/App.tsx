import { useEffect, useState } from 'react';
import AppTitleBar from './components/AppTitleBar';
import ToolsWorkspace, { type ToolView } from './components/ToolsWorkspace';
import WorkspaceSidebar, { type WorkspaceSection } from './components/WorkspaceSidebar';
import SessionCreateDialog from './components/session/SessionCreateDialog';
import SessionWorkspace from './components/session/SessionWorkspace';
import { applyTheme, getStoredTheme, type AppTheme } from './services/theme';
import { useAppLogCapture } from './services/useAppLogCapture';
import { useSessionEvents } from './services/useSessionEvents';
import { useSessionStore } from './store/useSessionStore';

export default function App() {
  return <GroundStationApp />;
}

function GroundStationApp() {
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [editSessionId, setEditSessionId] = useState<string | undefined>(undefined);
  const [theme, setTheme] = useState<AppTheme>(getStoredTheme);
  const [workspaceSection, setWorkspaceSection] = useState<WorkspaceSection>('live');
  const [activeTool, setActiveTool] = useState<ToolView>('overview');
  const [firmwareOpened, setFirmwareOpened] = useState(false);
  const [firmwareFlashing, setFirmwareFlashing] = useState(false);
  const sessionsById = useSessionStore((state) => state.sessionsById);
  const sessionOrder = useSessionStore((state) => state.sessionOrder);
  const activeSessionId = useSessionStore((state) => state.activeSessionId);
  const setActiveSession = useSessionStore((state) => state.setActiveSession);
  const appError = useSessionStore((state) => state.appError);
  const setAppError = useSessionStore((state) => state.setAppError);

  useSessionEvents();
  useAppLogCapture();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        const sessionState = useSessionStore.getState();
        const currentSessionId = sessionState.activeSessionId;
        if (
          currentSessionId
          && sessionState.repeatSendActiveBySession[currentSessionId]
          && !window.confirm(
            'A repeat send is running in Console. Open Diagnostics and stop sending?',
          )
        ) {
          return;
        }
        setActiveTool('diagnostics');
        setWorkspaceSection('tools');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const activeConfig = activeSessionId ? sessionsById[activeSessionId] : undefined;
  const activeResourceSection = activeConfig?.transport.kind === 'file' ? 'logs' : 'live';
  const visibleSection = workspaceSection === 'tools'
    ? 'tools'
    : activeConfig
      ? activeResourceSection
      : workspaceSection;

  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(nextTheme);
    setTheme(nextTheme);
  };

  const openCreateDialog = () => {
    setEditSessionId(undefined);
    setShowCreateDialog(true);
  };

  const selectWorkspaceSection = (nextSection: WorkspaceSection) => {
    const leavingActiveSession = nextSection === 'tools' || nextSection !== activeResourceSection;
    if (
      leavingActiveSession
      && activeSessionId
      && useSessionStore.getState().repeatSendActiveBySession[activeSessionId]
      && !window.confirm(
        'A repeat send is running in Console. Leave this workspace and stop sending?',
      )
    ) {
      return;
    }

    setWorkspaceSection(nextSection);
    if (nextSection === 'tools') {
      setActiveTool(firmwareFlashing ? 'firmware' : 'overview');
      return;
    }

    if (activeConfig && activeResourceSection === nextSection) return;

    const nextSessionId = sessionOrder.find((sessionId) => {
      const config = sessionsById[sessionId];
      if (!config) return false;
      return nextSection === 'logs'
        ? config.transport.kind === 'file'
        : config.transport.kind !== 'file';
    }) ?? null;
    setActiveSession(nextSessionId);
  };

  const selectTool = (tool: Exclude<ToolView, 'overview'>) => {
    if (tool === 'firmware') setFirmwareOpened(true);
    setActiveTool(tool);
    setWorkspaceSection('tools');
  };

  return (
    <div className="fixed inset-0 flex flex-col bg-slate-900 text-slate-50 overflow-hidden">
      <AppTitleBar
        theme={theme}
        onToggleTheme={toggleTheme}
        closeWarning={firmwareFlashing
          ? 'Firmware flashing is still in progress. Closing the application will interrupt it.'
          : undefined}
      />

      <main className="flex min-h-0 flex-1 bg-slate-950">
        <WorkspaceSidebar
          section={visibleSection}
          onSelectSection={selectWorkspaceSection}
          onCreate={openCreateDialog}
          onEdit={(id) => {
            setEditSessionId(id);
            setShowCreateDialog(true);
          }}
          activeTool={activeTool}
          firmwareFlashing={firmwareFlashing}
          onSelectTool={selectTool}
        />

        <section className="flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-950">
          {appError && (
            <div className="flex items-center justify-between gap-3 border-b border-red-800 bg-red-950/50 px-4 py-2 text-xs text-red-200">
              <span>{appError}</span>
              <button
                type="button"
                onClick={() => setAppError(null)}
                className="rounded px-2 py-1 text-red-400 transition-colors hover:bg-red-900/50 hover:text-red-200"
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-hidden">
            <div className={visibleSection === 'tools' ? 'h-full' : 'hidden'}>
              <ToolsWorkspace
                activeTool={activeTool}
                firmwareOpened={firmwareOpened}
                onSelectTool={selectTool}
                onFirmwareFlashingChange={setFirmwareFlashing}
              />
            </div>

            {visibleSection !== 'tools' && (
              <SessionWorkspace
                resourceKind={visibleSection}
                onCreateSession={openCreateDialog}
                onEditSession={(id) => {
                  setEditSessionId(id);
                  setShowCreateDialog(true);
                }}
              />
            )}
          </div>
        </section>
      </main>

      {showCreateDialog ? (
        <SessionCreateDialog
          key={editSessionId ?? 'new'}
          open={showCreateDialog}
          onClose={() => {
            setShowCreateDialog(false);
            setEditSessionId(undefined);
          }}
          editSessionId={editSessionId}
        />
      ) : null}

    </div>
  );
}
