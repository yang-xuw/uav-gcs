export const firmwareSectionClass = 'rounded-xl border border-slate-800 bg-slate-900/60 p-4';
export const firmwareLabelClass = 'mb-2 block text-xs font-medium text-slate-400';

/**
 * How a firmware stage is presented. `transfer` stages report byte progress;
 * `busy` stages are waits whose duration the device does not report.
 */
export type FirmwarePhase = 'idle' | 'busy' | 'transfer' | 'success' | 'attention' | 'failed';

export interface FirmwareStageView {
  label: string;
  phase: FirmwarePhase;
}

const SHARED_STAGES: Record<string, FirmwareStageView> = {
  idle: { label: 'Ready', phase: 'idle' },
  starting: { label: 'Starting', phase: 'busy' },
  waiting: { label: 'Waiting for bootloader', phase: 'busy' },
  verifying: { label: 'Verifying', phase: 'busy' },
  done: { label: 'Complete', phase: 'success' },
  cancelled: { label: 'Cancelled', phase: 'attention' },
  error: { label: 'Failed', phase: 'failed' },
};

const PX4_STAGES: Record<string, FirmwareStageView> = {
  ...SHARED_STAGES,
  syncing: { label: 'Connecting', phase: 'busy' },
  'reading-info': { label: 'Reading device', phase: 'busy' },
  erasing: { label: 'Erasing flash', phase: 'busy' },
  programming: { label: 'Writing firmware', phase: 'transfer' },
  booting: { label: 'Rebooting', phase: 'busy' },
};

const CDC_STAGES: Record<string, FirmwareStageView> = {
  ...SHARED_STAGES,
  validating: { label: 'Validating package', phase: 'busy' },
  reconnecting: { label: 'Reconnecting', phase: 'busy' },
  beginning: { label: 'Starting transfer', phase: 'busy' },
  transferring: { label: 'Writing firmware', phase: 'transfer' },
  verifying: { label: 'Verifying and committing', phase: 'busy' },
  cancelling: { label: 'Cancelling', phase: 'busy' },
  rebooting: { label: 'Rebooting', phase: 'busy' },
  ready: { label: 'Device ready', phase: 'idle' },
  committed: { label: 'Committed · reboot unconfirmed', phase: 'attention' },
  warning: { label: 'Needs attention', phase: 'attention' },
};

function describe(stages: Record<string, FirmwareStageView>, stage: string): FirmwareStageView {
  return stages[stage] ?? { label: stage, phase: 'busy' };
}

export const px4StageView = (stage: string) => describe(PX4_STAGES, stage);
export const cdcStageView = (stage: string) => describe(CDC_STAGES, stage);
