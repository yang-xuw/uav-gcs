import { Keyboard, ScrollText, ShieldCheck, Upload } from 'lucide-react';
import AppLogPanel from './AppLogPanel';
import BootloaderPanel from './BootloaderDialog';

export type ToolView = 'overview' | 'firmware' | 'diagnostics';

interface Props {
  activeTool: ToolView;
  firmwareOpened: boolean;
  onSelectTool: (tool: Exclude<ToolView, 'overview'>) => void;
  onFirmwareFlashingChange: (flashing: boolean) => void;
}

function ToolsOverview({
  onSelectTool,
}: Pick<Props, 'onSelectTool'>) {
  return (
    <div className="h-full overflow-y-auto bg-slate-950 p-8">
      <div className="mx-auto max-w-4xl">
        <div className="mb-8">
          <div className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-400">
            Utilities
          </div>
          <h1 className="mt-2 text-2xl font-semibold text-slate-100">Application Tools</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-500">
            Maintenance and diagnostics live here, separate from vehicle connections and flight-log documents.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <button
            type="button"
            onClick={() => onSelectTool('firmware')}
            className="group rounded-xl border border-slate-800 bg-slate-900 p-5 text-left transition-colors hover:border-amber-800 hover:bg-amber-950/10"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-950/50 text-amber-300 transition-colors group-hover:bg-amber-900/50">
              <Upload size={20} />
            </span>
            <span className="mt-5 block text-base font-semibold text-slate-200">Firmware Flash</span>
            <span className="mt-2 block text-sm leading-6 text-slate-500">
              Connect through the PX4 bootloader, erase flash, program firmware, and verify CRC.
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTool('diagnostics')}
            className="group rounded-xl border border-slate-800 bg-slate-900 p-5 text-left transition-colors hover:border-cyan-800 hover:bg-cyan-950/10"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-cyan-950/50 text-cyan-300 transition-colors group-hover:bg-cyan-900/50">
              <ScrollText size={20} />
            </span>
            <span className="mt-5 block text-base font-semibold text-slate-200">App Diagnostics</span>
            <span className="mt-2 block text-sm leading-6 text-slate-500">
              Inspect frontend, backend, transport, and session errors collected during this run.
            </span>
          </button>
        </div>

        <div className="mt-6 grid grid-cols-[1fr_auto] items-center gap-4 rounded-xl border border-slate-800 bg-slate-900/60 px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-950/40 text-emerald-300">
              <ShieldCheck size={17} />
            </span>
            <div>
              <div className="text-sm font-medium text-slate-300">Flight controls require confirmation</div>
              <div className="mt-0.5 text-xs text-slate-500">
                ARM, DISARM, and RTL require a second click within four seconds.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-500">
            <Keyboard size={14} />
            Ctrl + Alt + L
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ToolsWorkspace({
  activeTool,
  firmwareOpened,
  onSelectTool,
  onFirmwareFlashingChange,
}: Props) {
  return (
    <div className="h-full overflow-hidden bg-slate-950">
      {activeTool === 'overview' && <ToolsOverview onSelectTool={onSelectTool} />}

      {firmwareOpened && (
        <div className={activeTool === 'firmware' ? 'h-full' : 'hidden'}>
          <BootloaderPanel onFlashingChange={onFirmwareFlashingChange} />
        </div>
      )}

      {activeTool === 'diagnostics' && <AppLogPanel />}
    </div>
  );
}
