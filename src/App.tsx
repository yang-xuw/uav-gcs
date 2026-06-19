import { useEffect, useState } from 'react';
import { Layers } from 'lucide-react';
import AppLogPanel from './components/AppLogPanel';
import BootloaderDialog from './components/BootloaderDialog';
import SessionCreateDialog from './components/session/SessionCreateDialog';
import SessionSidebar from './components/session/SessionSidebar';
import SessionWorkspace from './components/session/SessionWorkspace';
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

  return (
    <div className="fixed inset-0 p-4 flex flex-col gap-4 bg-[#0f172a] text-white overflow-hidden">
      <header className="bg-slate-800 h-16 shrink-0 rounded-xl border border-slate-700 flex items-center justify-between px-6 shadow-lg">
        <div className="flex items-center gap-3 text-violet-400 font-bold text-xl tracking-widest">
          <Layers size={28} />
          <span>
            WEB GCS{' '}
            <button
              type="button"
              onDoubleClick={() => setShowAppLogPanel((open) => !open)}
              className="text-slate-500 text-sm"
            >
              v2.0
            </button>
          </span>
        </div>
        <div />
      </header>

      <main className="flex-1 flex gap-4 min-h-0">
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
