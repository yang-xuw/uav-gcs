import { useEffect, useState } from 'react';
import AppTitleBar from './components/AppTitleBar';
import SettingsDialog from './components/SettingsDialog';
import ConfirmDialogHost from './components/ui/ConfirmDialogHost';
import AppErrorBoundary from './components/ui/AppErrorBoundary';
import ToastHost from './components/ui/ToastHost';
import ToolsWorkspace, { type ToolView } from './components/ToolsWorkspace';
import WorkspaceSidebar, { type WorkspaceSection } from './components/WorkspaceSidebar';
import SessionCreateDialog from './components/session/SessionCreateDialog';
import SessionWorkspace from './components/session/SessionWorkspace';
import { applyVisualPreferences } from './services/appPreferences';
import { initializeConnectionProfiles } from './services/connectionProfiles';
import { useAppLogCapture } from './services/useAppLogCapture';
import { useSessionEvents } from './services/useSessionEvents';
import { useSessionRecovery } from './services/useSessionRecovery';
import { useAppLogStore } from './store/useAppLogStore';
import { useAppPreferencesStore } from './store/useAppPreferencesStore';
import { requestConfirmation } from './store/useConfirmDialogStore';
import { useSessionStore } from './store/useSessionStore';

interface LastWorkspace {
  section: WorkspaceSection;
  activeTool: ToolView;
}

const LAST_WORKSPACE_STORAGE_KEY = 'uav-gcs-last-workspace';

function loadLastWorkspace(): LastWorkspace {
  try {
    const raw = window.localStorage.getItem(LAST_WORKSPACE_STORAGE_KEY);
    if (!raw) return { section: 'live', activeTool: 'overview' };
    const parsed = JSON.parse(raw) as Partial<LastWorkspace>;
    const section = parsed.section === 'logs' || parsed.section === 'tools'
      ? parsed.section
      : 'live';
    const activeTool = parsed.activeTool === 'firmware' || parsed.activeTool === 'diagnostics'
      ? parsed.activeTool
      : 'overview';
    return { section, activeTool };
  } catch {
    return { section: 'live', activeTool: 'overview' };
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <GroundStationApp />
    </AppErrorBoundary>
  );
}

function GroundStationApp() {
  const initialWorkspace = useState(() => (
    useAppPreferencesStore.getState().preferences.restoreWorkspace
      ? loadLastWorkspace()
      : { section: 'live' as const, activeTool: 'overview' as const }
  ))[0];
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [editSessionId, setEditSessionId] = useState<string | undefined>(undefined);
  const [showSettings, setShowSettings] = useState(false);
  const [workspaceSection, setWorkspaceSection] = useState<WorkspaceSection>(initialWorkspace.section);
  const [activeTool, setActiveTool] = useState<ToolView>(initialWorkspace.activeTool);
  const [firmwareOpened, setFirmwareOpened] = useState(initialWorkspace.activeTool === 'firmware');
  const [firmwareFlashing, setFirmwareFlashing] = useState(false);
  const preferences = useAppPreferencesStore((state) => state.preferences);
  const updatePreferences = useAppPreferencesStore((state) => state.updatePreferences);
  const sessionsById = useSessionStore((state) => state.sessionsById);
  const sessionOrder = useSessionStore((state) => state.sessionOrder);
  const activeSessionId = useSessionStore((state) => state.activeSessionId);
  const setActiveSession = useSessionStore((state) => state.setActiveSession);

  useSessionEvents();
  useAppLogCapture();
  useSessionRecovery();

  useEffect(() => {
    void initializeConnectionProfiles();
  }, []);

  useEffect(() => {
    const applyCurrentVisualPreferences = () => {
      applyVisualPreferences(useAppPreferencesStore.getState().preferences);
    };
    applyCurrentVisualPreferences();

    if (preferences.theme !== 'system') return undefined;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    media.addEventListener('change', applyCurrentVisualPreferences);
    return () => media.removeEventListener('change', applyCurrentVisualPreferences);
  }, [preferences.density, preferences.theme]);

  useEffect(() => {
    useAppLogStore.getState().trimToLimit(preferences.appLogLimit);
  }, [preferences.appLogLimit]);

  useEffect(() => {
    window.localStorage.setItem(
      LAST_WORKSPACE_STORAGE_KEY,
      JSON.stringify({ section: workspaceSection, activeTool }),
    );
  }, [activeTool, workspaceSection]);

  useEffect(() => {
    const handleKeyDown = async (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        const sessionState = useSessionStore.getState();
        const currentSessionId = sessionState.activeSessionId;
        if (
          currentSessionId
          && sessionState.repeatSendActiveBySession[currentSessionId]
          && !await requestConfirmation({
            title: 'Leave Console?',
            message: 'A repeat send is running. Opening Diagnostics will stop the repeated transmission.',
            confirmLabel: 'Open Diagnostics',
            tone: 'warning',
          })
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

  const openCreateDialog = () => {
    setEditSessionId(undefined);
    setShowCreateDialog(true);
  };

  const selectWorkspaceSection = async (nextSection: WorkspaceSection) => {
    const leavingActiveSession = nextSection === 'tools' || nextSection !== activeResourceSection;
    if (
      leavingActiveSession
      && activeSessionId
      && useSessionStore.getState().repeatSendActiveBySession[activeSessionId]
      && !await requestConfirmation({
        title: 'Leave current workspace?',
        message: 'A repeat send is running in Console. Leaving this workspace will stop the repeated transmission.',
        confirmLabel: 'Leave Workspace',
        tone: 'warning',
      })
    ) {
      return;
    }

    setWorkspaceSection(nextSection);
    if (nextSection === 'tools') {
      if (preferences.sidebarCollapsed) {
        updatePreferences({ sidebarCollapsed: false });
      }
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
          sidebarCollapsed={preferences.sidebarCollapsed}
          onToggleSidebar={() => updatePreferences({
            sidebarCollapsed: !preferences.sidebarCollapsed,
          })}
          onOpenSettings={() => setShowSettings(true)}
        />

        <section className="flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-950">
          <div className="min-h-0 flex-1 overflow-hidden">
            <div className={visibleSection === 'tools' ? 'h-full' : 'hidden'}>
              <ToolsWorkspace
                activeTool={activeTool}
                firmwareOpened={firmwareOpened}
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

      <SettingsDialog open={showSettings} onClose={() => setShowSettings(false)} />
      <ConfirmDialogHost />
      <ToastHost />

    </div>
  );
}
