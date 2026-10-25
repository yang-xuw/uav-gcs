import { lazy, Suspense, useEffect, useState } from 'react';
import AppTitleBar from './components/AppTitleBar';
import ToolsWorkspace, { type ToolView } from './components/ToolsWorkspace';
import WorkspaceSidebar, { type WorkspaceSection } from './components/WorkspaceSidebar';
import SessionWorkspace from './components/session/SessionWorkspace';
import AppErrorBoundary from './components/ui/AppErrorBoundary';
import ConfirmDialogHost from './components/ui/ConfirmDialogHost';
import ContextMenuHost from './components/ui/ContextMenuHost';
import Modal from './components/ui/Modal';
import ToastHost from './components/ui/ToastHost';
import { applyVisualPreferences } from './services/appPreferences';
import { initializeConnectionProfiles } from './services/connectionProfiles';
import { useAppLogCapture } from './services/useAppLogCapture';
import { useMemoryBudget } from './services/useMemoryBudget';
import { useSessionEvents } from './services/useSessionEvents';
import { useAutomaticParameters } from './services/mavlink/useAutomaticParameters';
import { useSessionRecovery } from './services/useSessionRecovery';
import { useWorkspaceNavigation } from './services/useWorkspaceNavigation';
import { appendAppLog, useAppLogStore } from './store/useAppLogStore';
import { useAppPreferencesStore } from './store/useAppPreferencesStore';

const SettingsDialog = lazy(() => import('./components/SettingsDialog'));
const SessionCreateDialog = lazy(() => import('./components/session/SessionCreateDialog'));

function LoadingDialog({ title, onClose }: { title: string; onClose: () => void; }) {
  return <Modal open title={title} onClose={onClose}><p className="p-5 text-sm text-slate-400">Loading…</p></Modal>;
}

export default function App() {
  return (
    <AppErrorBoundary>
      <GroundStationApp />
    </AppErrorBoundary>
  );
}

function GroundStationApp() {
  const { section: visibleSection, activeTool, selectSection, selectTool: navigateTool } = useWorkspaceNavigation();
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [editSessionId, setEditSessionId] = useState<string | undefined>(undefined);
  const [showSettings, setShowSettings] = useState(false);
  const [firmwareOpened, setFirmwareOpened] = useState(activeTool === 'firmware');
  const [firmwareFlashing, setFirmwareFlashing] = useState(false);
  const [cdcFirmwareOpened, setCdcFirmwareOpened] = useState(activeTool === 'cdc-firmware');
  const [cdcFirmwareRunning, setCdcFirmwareRunning] = useState(false);
  const preferences = useAppPreferencesStore((state) => state.preferences);
  const updatePreferences = useAppPreferencesStore((state) => state.updatePreferences);

  useMemoryBudget();
  useSessionEvents();
  useAutomaticParameters();
  useAppLogCapture();
  useSessionRecovery();

  useEffect(() => {
    const mountedAt = performance.now();
    const timer = window.setTimeout(() => appendAppLog({
      level: 'info', scope: 'startup',
      message: `Interface mounted ${mountedAt.toFixed(0)} ms after page navigation.`,
    }), 0);
    return () => window.clearTimeout(timer);
  }, []);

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
  }, [preferences.theme]);

  useEffect(() => {
    useAppLogStore.getState().trimToLimit(preferences.appLogLimit);
  }, [preferences.appLogLimit]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        navigateTool('diagnostics');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [navigateTool]);

  const openCreateDialog = () => {
    setEditSessionId(undefined);
    setShowCreateDialog(true);
  };

  const selectWorkspaceSection = (nextSection: WorkspaceSection) => {
    selectSection(nextSection);
    if (nextSection === 'tools') {
      if (preferences.sidebarCollapsed) {
        updatePreferences({ sidebarCollapsed: false });
      }
    }
  };

  const selectTool = (tool: Exclude<ToolView, 'overview'>) => {
    if (tool === 'firmware') setFirmwareOpened(true);
    if (tool === 'cdc-firmware') setCdcFirmwareOpened(true);
    navigateTool(tool);
  };

  return (
    <div className="fixed inset-0 flex flex-col bg-slate-900 text-slate-50 overflow-hidden">
      <AppTitleBar
        closeWarning={firmwareFlashing || cdcFirmwareRunning
          ? 'A firmware task is still in progress. Closing the application will interrupt it.'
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
          cdcFirmwareRunning={cdcFirmwareRunning}
          onSelectTool={selectTool}
          sidebarCollapsed={preferences.sidebarCollapsed}
          sidebarWidth={preferences.sidebarWidth}
          onSidebarWidthChange={sidebarWidth => updatePreferences({ sidebarWidth })}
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
                firmwareActive={visibleSection === 'tools' && activeTool === 'firmware'}
                onFirmwareFlashingChange={setFirmwareFlashing}
                firmwareFlashing={firmwareFlashing}
                cdcFirmwareOpened={cdcFirmwareOpened}
                cdcFirmwareActive={visibleSection === 'tools' && activeTool === 'cdc-firmware'}
                cdcFirmwareRunning={cdcFirmwareRunning}
                onCdcFirmwareRunningChange={setCdcFirmwareRunning}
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
        <Suspense fallback={<LoadingDialog title={editSessionId ? 'Edit Connection' : 'New Connection'} onClose={() => setShowCreateDialog(false)} />}>
          <SessionCreateDialog
            key={editSessionId ?? 'new'}
            open={showCreateDialog}
            onClose={() => {
              setShowCreateDialog(false);
              setEditSessionId(undefined);
            }}
            editSessionId={editSessionId}
          />
        </Suspense>
      ) : null}

      {showSettings && <Suspense fallback={<LoadingDialog title="Settings" onClose={() => setShowSettings(false)} />}>
        <SettingsDialog open onClose={() => setShowSettings(false)} />
      </Suspense>}
      <ConfirmDialogHost />
      <ContextMenuHost />
      <ToastHost />

    </div>
  );
}
