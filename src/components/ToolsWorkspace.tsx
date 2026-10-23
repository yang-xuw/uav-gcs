import { Wrench } from 'lucide-react';
import { lazy, Suspense } from 'react';
import PanelEmptyState from './session/shared/PanelEmptyState';

const AppLogPanel = lazy(() => import('./AppLogPanel'));
const BootloaderPanel = lazy(() => import('./BootloaderDialog'));
const CdcFirmwarePanel = lazy(() => import('./CdcFirmwarePanel'));

export type ToolView = 'overview' | 'firmware' | 'cdc-firmware' | 'diagnostics';

interface Props {
  activeTool: ToolView;
  firmwareOpened: boolean;
  firmwareActive: boolean;
  onFirmwareFlashingChange: (flashing: boolean) => void;
  firmwareFlashing: boolean;
  cdcFirmwareOpened: boolean;
  cdcFirmwareActive: boolean;
  cdcFirmwareRunning: boolean;
  onCdcFirmwareRunningChange: (running: boolean) => void;
}

function ToolsOverview() {
  return (
    <div className="flex h-full items-center justify-center bg-slate-950 px-6">
      <div className="max-w-md text-center">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-slate-500">
          <Wrench size={24} />
        </div>
        <h2 className="text-lg font-semibold text-slate-200">No tool selected</h2>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          Choose a firmware updater or App Diagnostics from the sidebar.
        </p>
      </div>
    </div>
  );
}

export default function ToolsWorkspace({
  activeTool,
  firmwareOpened,
  firmwareActive,
  onFirmwareFlashingChange,
  firmwareFlashing,
  cdcFirmwareOpened,
  cdcFirmwareActive,
  cdcFirmwareRunning,
  onCdcFirmwareRunningChange,
}: Props) {
  return (
    <div className="h-full overflow-hidden bg-slate-950">
      {activeTool === 'overview' && <ToolsOverview />}

      {firmwareOpened && (
        <div className={activeTool === 'firmware' ? 'h-full' : 'hidden'}>
          <Suspense fallback={<PanelEmptyState>Loading firmware tool…</PanelEmptyState>}>
            <BootloaderPanel
              active={firmwareActive && !cdcFirmwareRunning}
              blocked={cdcFirmwareRunning}
              onFlashingChange={onFirmwareFlashingChange}
            />
          </Suspense>
        </div>
      )}

      {cdcFirmwareOpened && <div className={activeTool === 'cdc-firmware' ? 'h-full' : 'hidden'}>
        <Suspense fallback={<PanelEmptyState>Loading CDC firmware tool…</PanelEmptyState>}>
          <CdcFirmwarePanel active={cdcFirmwareActive} blocked={firmwareFlashing} onRunningChange={onCdcFirmwareRunningChange} />
        </Suspense>
      </div>}

      {activeTool === 'diagnostics' && <Suspense fallback={<PanelEmptyState>Loading diagnostics…</PanelEmptyState>}>
        <AppLogPanel />
      </Suspense>}
    </div>
  );
}
