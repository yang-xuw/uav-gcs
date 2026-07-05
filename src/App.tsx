import { useEffect, useState } from 'react';
import AppLogPanel from './components/AppLogPanel';
import AppTitleBar from './components/AppTitleBar';
import BootloaderDialog from './components/BootloaderDialog';
import SessionCreateDialog from './components/session/SessionCreateDialog';
import SessionSidebar from './components/session/SessionSidebar';
import SessionWorkspace from './components/session/SessionWorkspace';
import { applyTheme, getStoredTheme, type AppTheme } from './services/theme';
import { useAppLogCapture } from './services/useAppLogCapture';
import { useSessionEvents } from './services/useSessionEvents';

export default function App() {
  return <GroundStationApp />;
}

function GroundStationApp() {
  const [showBootloaderDialog, setShowBootloaderDialog] = useState(false);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showAppLogPanel, setShowAppLogPanel] = useState(false);
  const [editSessionId, setEditSessionId] = useState<string | undefined>(undefined);
  const [theme, setTheme] = useState<AppTheme>(getStoredTheme);

  useSessionEvents();
  useAppLogCapture();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        setShowAppLogPanel((open) => !open);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    applyTheme(nextTheme);
    setTheme(nextTheme);
  };

  return (
    <div className="fixed inset-0 flex flex-col bg-slate-900 text-slate-50 overflow-hidden">
      <AppTitleBar
        theme={theme}
        onToggleTheme={toggleTheme}
        onToggleAppLog={() => setShowAppLogPanel((open) => !open)}
      />

      <main className="flex min-h-0 flex-1 gap-4 p-4 pt-3">
        <div className="w-56 shrink-0">
          <SessionSidebar
            onCreate={() => {
              setEditSessionId(undefined);
              setShowCreateDialog(true);
            }}
            onEdit={(id) => {
              setEditSessionId(id);
              setShowCreateDialog(true);
            }}
            onOpenBootloader={() => setShowBootloaderDialog(true)}
          />
        </div>
        <section className="flex-1 bg-slate-800 rounded-xl border border-slate-700 overflow-hidden shadow-lg">
          <SessionWorkspace
            onEditSession={(id) => {
              setEditSessionId(id);
              setShowCreateDialog(true);
            }}
          />
        </section>
      </main>

      {showCreateDialog ? (
        <SessionCreateDialog
          open={showCreateDialog}
          onClose={() => {
            setShowCreateDialog(false);
            setEditSessionId(undefined);
          }}
          editSessionId={editSessionId}
        />
      ) : null}

      {showBootloaderDialog && (
        <BootloaderDialog onClose={() => setShowBootloaderDialog(false)} />
      )}

      <AppLogPanel
        open={showAppLogPanel}
        onClose={() => setShowAppLogPanel(false)}
      />
    </div>
  );
}
