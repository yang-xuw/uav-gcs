import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { FirmwareLogEntry } from '../../models/firmwareTask';
import { firmwareSectionClass, type FirmwarePhase, type FirmwareStageView } from './firmwareStages';

/** Seconds without byte progress before the panel explains that the device is busy. */
const STALL_SECONDS = 2;

interface ProgressClock {
  stage: string;
  percent: number;
  stageAt: number;
  progressAt: number;
  now: number;
}

/**
 * Measures how long the current stage and the current percentage have lasted.
 * Values start at zero after each change and only tick while the task runs.
 */
function useProgressClock(stage: string, percent: number, running: boolean) {
  const [clock, setClock] = useState<ProgressClock | null>(null);
  useEffect(() => {
    if (!running) return;
    // This effect reruns on every stage or percentage change, so its start time
    // is when the current value was first seen.
    const changedAt = Date.now();
    const timer = setInterval(() => setClock(previous => {
      const sameStage = previous?.stage === stage;
      return {
        stage,
        percent,
        stageAt: sameStage ? previous.stageAt : changedAt,
        progressAt: sameStage && previous.percent === percent ? previous.progressAt : changedAt,
        now: Date.now(),
      };
    }), 500);
    return () => clearInterval(timer);
  }, [stage, percent, running]);

  if (!running || !clock || clock.stage !== stage) return { stageSeconds: 0, idleSeconds: 0 };
  return {
    stageSeconds: Math.floor((clock.now - clock.stageAt) / 1000),
    idleSeconds: clock.percent === percent ? Math.floor((clock.now - clock.progressAt) / 1000) : 0,
  };
}

const LABEL_TONES: Record<FirmwarePhase, string> = {
  idle: 'text-slate-300',
  busy: 'text-slate-300',
  transfer: 'text-slate-300',
  success: 'text-emerald-400',
  attention: 'text-amber-400',
  failed: 'text-red-400',
};

const BAR_TONES: Record<FirmwarePhase, string> = {
  idle: 'bg-cyan-500',
  busy: 'bg-cyan-500',
  transfer: 'bg-cyan-500',
  success: 'bg-emerald-500',
  attention: 'bg-amber-500',
  failed: 'bg-red-500',
};

function ProgressBar({ phase, percent }: { phase: FirmwarePhase; percent: number }) {
  const clamped = Math.min(100, Math.max(0, percent));
  // A wait with no written bytes has no meaningful fill, so show an indeterminate track.
  const indeterminate = phase === 'busy' && clamped === 0;
  const width = phase === 'success' || indeterminate ? 100 : clamped;
  const motion = phase === 'busy' ? 'animate-pulse' : '';
  const opacity = indeterminate ? 'opacity-40' : '';
  return (
    <div role="progressbar" aria-label="Firmware written" aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={indeterminate ? undefined : Math.round(clamped)} className="h-2 overflow-hidden rounded-full bg-slate-950">
      <div className={`h-full rounded-full transition-[width] duration-300 ${BAR_TONES[phase]} ${motion} ${opacity}`}
        style={{ width: `${width}%` }} />
    </div>
  );
}

export function FirmwareProgress({ stage, view, percent, message, running, showBar = true, children }: {
  stage: string;
  view: FirmwareStageView;
  percent: number;
  message: string;
  running: boolean;
  showBar?: boolean;
  children?: ReactNode;
}) {
  const { stageSeconds, idleSeconds } = useProgressClock(stage, percent, running);
  const busy = running && view.phase === 'busy';
  const stalled = running && view.phase === 'transfer' && idleSeconds >= STALL_SECONDS;
  return (
    <section className={firmwareSectionClass}>
      <div className="mb-2 flex items-center justify-between gap-3 text-xs">
        <span className={LABEL_TONES[view.phase]}>{view.label}</span>
        <span className="inline-flex items-center gap-2 font-mono tabular-nums text-slate-400">
          {busy && <RefreshCw size={12} className="animate-spin text-cyan-400" aria-hidden />}
          {busy && stageSeconds > 0 && <span>{stageSeconds} s</span>}
          {showBar && !busy && <span>{Math.floor(Math.min(100, Math.max(0, percent)))}%</span>}
        </span>
      </div>
      {showBar && <ProgressBar phase={view.phase} percent={percent} />}
      <p role={view.phase === 'failed' ? 'alert' : 'status'} className="mt-2 text-xs leading-5 text-slate-400">{message}</p>
      {stalled && (
        <p className="mt-1 text-xs text-slate-500">
          No acknowledgement for {idleSeconds} s; the device may be erasing or writing flash.
        </p>
      )}
      {children}
    </section>
  );
}

const LOG_TONES: Record<string, string> = {
  error: 'text-red-300',
  warn: 'text-amber-400',
};

export function FirmwareTaskLog({ entries, visible }: { entries: FirmwareLogEntry[]; visible: boolean }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (visible) end.current?.scrollIntoView({ block: 'nearest' });
  }, [visible, entries]);
  if (entries.length === 0) return null;
  return (
    <section className={firmwareSectionClass}>
      <h2 className="mb-2 text-xs font-medium text-slate-400">Task log</h2>
      <div className="plot-scrollbar max-h-64 select-text overflow-y-auto font-mono text-xs leading-5">
        {entries.map((entry, index) => (
          <div key={`${index}:${entry.timestampMs}`} className={LOG_TONES[entry.level] ?? 'text-slate-400'}>
            <span className="text-slate-600">{new Date(entry.timestampMs).toLocaleTimeString()} </span>
            {entry.message}
          </div>
        ))}
        <div ref={end} />
      </div>
    </section>
  );
}

export function FirmwareTaskBadge({ running, cancelling }: { running: boolean; cancelling: boolean }) {
  if (!running) return null;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-800/70 bg-amber-950/30 px-2.5 py-1.5 text-xs text-amber-300">
      <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
      {cancelling ? 'Cancelling…' : 'Update in progress'}
    </span>
  );
}
