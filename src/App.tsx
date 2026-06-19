import { lazy, Suspense, useState } from 'react';
import { Upload, Layers } from 'lucide-react';
import { useSessionEvents } from './services/useSessionEvents';

const BootloaderDialog = lazy(() => import('./components/BootloaderDialog'));
const SessionSidebar = lazy(() => import('./components/session/SessionSidebar'));
const SessionWorkspace = lazy(() => import('./components/session/SessionWorkspace'));
const SessionCreateDialog = lazy(() => import('./components/session/SessionCreateDialog'));

function PanelFallback({ label }: { label: string }) {
  return (
    <div className="flex h-full items-center justify-center text-xs text-slate-500">
      {label}
    </div>
  );
}

function OverlayFallback({ label }: { label: string }) {
  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-950/70 text-sm text-slate-300 backdrop-blur-sm">
      {label}
    </div>
  );
}

export default function App() {
  return <GroundStationApp />;
}

function GroundStationApp() {
  const [showBootloaderDialog, setShowBootloaderDialog] = useState(false);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [editSessionId, setEditSessionId] = useState<string | undefined>(undefined);

  // Wire generic session events into the store.
  useSessionEvents();

  return (
    <div className="fixed inset-0 p-4 flex flex-col gap-4 bg-[#0f172a] text-white overflow-hidden">

      {/* Workspace header */}
      <header className="bg-slate-800 h-16 shrink-0 rounded-xl border border-slate-700 flex items-center justify-between px-6 shadow-lg">
        <div className="flex items-center gap-3 text-violet-400 font-bold text-xl tracking-widest">
          <Layers size={28} />
          <span>WEB GCS <span className="text-slate-500 text-sm">v2.0</span></span>
        </div>
        <div className="flex items-center gap-4">
          <button
            onClick={() => setShowBootloaderDialog(true)}
            className="flex items-center gap-2 bg-slate-900 px-3 py-2 rounded-lg border border-amber-900/50 hover:bg-amber-900/30 transition-colors"
          >
            <Upload size={16} className="text-amber-400" />
            <span className="text-sm">FLASH</span>
          </button>
        </div>
      </header>

      {/* Main workspace */}
      <main className="flex-1 flex gap-4 min-h-0">
        <div className="w-56 shrink-0">
          <Suspense fallback={<PanelFallback label="Loading sessions..." />}>
            <SessionSidebar
              onCreate={() => {
                setEditSessionId(undefined);
                setShowCreateDialog(true);
              }}
              onEdit={(id) => {
                setEditSessionId(id);
                setShowCreateDialog(true);
              }}
            />
          </Suspense>
        </div>
        <section className="flex-1 bg-slate-800 rounded-xl border border-slate-700 overflow-hidden shadow-lg">
          <Suspense fallback={<PanelFallback label="Loading workspace..." />}>
            <SessionWorkspace
              onEditSession={(id) => {
                setEditSessionId(id);
                setShowCreateDialog(true);
              }}
            />
          </Suspense>
        </section>
      </main>

      {/* Dialogs */}
      <Suspense fallback={showCreateDialog ? <OverlayFallback label="Loading dialog..." /> : null}>
        <SessionCreateDialog
          open={showCreateDialog}
          onClose={() => {
            setShowCreateDialog(false);
            setEditSessionId(undefined);
          }}
          editSessionId={editSessionId}
        />
      </Suspense>

      {showBootloaderDialog && (
        <Suspense fallback={<OverlayFallback label="Loading bootloader..." />}>
          <BootloaderDialog onClose={() => setShowBootloaderDialog(false)} />
        </Suspense>
      )}
    </div>
  );
}
