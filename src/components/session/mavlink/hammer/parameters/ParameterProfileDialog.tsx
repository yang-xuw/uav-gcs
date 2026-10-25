import { useMemo } from 'react';
import type { ParameterProfile } from '../../../../../models/mavlink/hammer/parameterProfile';
import { parameterBatchActive, type ParameterBatchProgress } from '../../../../../models/parameters';
import { MAX_PROFILE_BATCH, planProfileRestore } from '../../../../../services/mavlink/hammer/parameters/profile';
import type { ParameterProfileSnapshot } from '../../../../../services/mavlink/hammer/parameters/profileActions';
import Button from '../../../../ui/Button';
import Modal from '../../../../ui/Modal';
import type { ParameterDevice } from '../../common/parameters/useParameterDevice';
import ParameterProfileProgress from './ParameterProfileProgress';
import ParameterProfileTable, { type ParameterProfileRow } from './ParameterProfileTable';

export type ParameterProfilePreview =
  | { kind: 'save'; snapshot: ParameterProfileSnapshot }
  | { kind: 'load'; name: string; profile: ParameterProfile };

interface Props {
  preview: ParameterProfilePreview;
  device: ParameterDevice;
  selected: ReadonlySet<string>;
  onSelection: (names: Set<string>) => void;
  batch?: ParameterBatchProgress;
  working: boolean;
  error: string;
  onClose: () => void;
  onSave: () => void;
  onApply: () => void;
  onStop: () => void;
}

export default function ParameterProfileDialog({
  preview, device, selected, onSelection, batch, working, error, onClose, onSave, onApply, onStop,
}: Props) {
  const saving = preview.kind === 'save';
  const profile = saving ? preview.snapshot.profile : preview.profile;
  const allParameters = profile.format === 'uav-gcs-parameters';
  const plan = useMemo(() => saving ? null : planProfileRestore(profile, device.params), [saving, profile, device.params]);
  const rows = useMemo<ParameterProfileRow[]>(() => {
    const rows = preview.kind === 'save'
      ? profile.parameters.map(entry => ({ entry, reference: preview.snapshot.defaults.get(entry.name) }))
      : (plan?.rows ?? []).map(row => ({
        entry: row.entry,
        reference: row.current,
        issue: row.issue ?? (!row.write ? 'Read-only · already matches' : undefined),
        applicable: Boolean(row.write),
      }));
    return rows.sort((a, b) => a.entry.name.localeCompare(b.entry.name, undefined, { numeric: true }));
  }, [preview, profile, plan]);
  const selectedRows = plan?.rows.filter(row => selected.has(row.entry.name)) ?? [];
  const invalidSelection = selectedRows.some(row => row.issue || !row.write);
  const needsReboot = selectedRows.some(row => row.rebootRequired);
  const active = parameterBatchActive(batch);
  const unavailable = !device.live || !device.peerConnected || device.busy || working;
  const title = saving ? (allParameters ? 'Save all parameters' : 'Save parameter differences') : 'Load parameters';
  const description = saving
    ? `${device.source?.label ?? 'Device'} · ${profile.parameters.length} parameters · ${new Date(profile.createdAt).toLocaleString()}`
    : `${preview.name} · ${allParameters ? 'All parameters' : 'Differences'} · ${device.source?.label ?? 'Device'}`;
  const differentDefinitions = !saving && profile.metadataHash !== (device.definitions?.metadataHash ?? null);

  return <Modal open title={title} description={description} size="large" onClose={onClose}>
    {differentDefinitions && <p className="shrink-0 border-b border-slate-800 px-5 py-2 text-xs text-amber-400">
      This file uses different parameter definitions. Review compatibility before applying.
    </p>}
    <ParameterProfileTable rows={rows} referenceLabel={saving ? 'Default value' : 'Device value'}
      valueLabel={saving ? 'Value to save' : 'File value'}
      selection={saving ? undefined : { names: selected, onChange: onSelection, disabled: active || working }} />
    <footer className="shrink-0 space-y-3 border-t border-slate-800 bg-slate-900 px-5 py-4 text-xs">
      {error && <p role="alert" className="plot-scrollbar max-h-24 overflow-auto whitespace-pre-wrap break-words text-amber-400">{error}</p>}
      {!saving && batch && <ParameterProfileProgress batch={batch} onStop={onStop} />}
      {!saving && <div className="space-y-1 text-amber-400">
        {selected.size > MAX_PROFILE_BATCH && <p>Select at most {MAX_PROFILE_BATCH} parameters per apply.</p>}
        {invalidSelection && <p>Deselect incompatible parameters before applying.</p>}
        {needsReboot && <p>Some selected parameters require a reboot.</p>}
      </div>}
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-48 flex-1 text-slate-500">
          {saving
            ? (rows.length ? 'The file will contain every listed parameter.' : 'All current values match firmware defaults.')
            : `${selected.size} / ${rows.length} selected · Other device values stay unchanged.`}
        </p>
        <Button size="sm" onClick={onClose} disabled={working}>Close preview</Button>
        {saving
          ? <Button size="sm" variant="primary" disabled={unavailable} onClick={onSave}>Save file ({rows.length})</Button>
          : <Button size="sm" variant="primary"
            disabled={unavailable || !selected.size || invalidSelection || selected.size > MAX_PROFILE_BATCH}
            onClick={onApply}>Apply selected ({selected.size})</Button>}
      </div>
    </footer>
  </Modal>;
}
