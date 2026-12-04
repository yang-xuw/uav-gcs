import { Check, MoreHorizontal, RefreshCw, Square } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ACTUATOR_FIELD_BY_ID, ACTUATOR_FIELDS, COMMON_FIELDS, actuatorCode, actuatorName, sameActuator, sameActuatorValue,
  type ActuatorSelection, type ActuatorValues } from '../../../../../models/mavlink/hammer/actuators';
import { parameterBatchActive, type ParameterBatchProgress } from '../../../../../models/parameters';
import {
  consumeSessionDraft, reportActuatorView, sameDeviceIdentity, sessionDraft, useDeviceHandoffStore,
} from '../../../../../services/automation/deviceHandoffs';
import { requireDevice } from '../../../../../services/automation/deviceTarget';
import { activeSelections, actuatorConfiguration, actuatorSnapshot, assignActuatorPort } from '../../../../../services/mavlink/hammer/actuators/configuration';
import { resolveActuatorLayout } from '../../../../../services/mavlink/hammer/actuators/kinematics';
import { validateActuators } from '../../../../../services/mavlink/hammer/actuators/validation';
import { dshotOptions } from '../../../../../services/mavlink/hammer/actuators/capabilities';
import { actuatorTestValues } from '../../../../../services/mavlink/hammer/actuators/testing';
import { cancelParameterBatch, saveParameterBatch } from '../../../../../services/SessionBridge';
import { useSessionStore } from '../../../../../store/useSessionStore';
import OperatorDraftReview from '../../../shared/OperatorDraftReview';
import ConfigurationMenu from '../../common/parameters/ConfigurationMenu';
import ConfigurationToolbar, { CONFIGURATION_ICON_BUTTON } from '../configuration/ConfigurationToolbar';
import Button from '../../../../ui/Button';
import type { ParameterDevice } from '../../common/parameters/useParameterDevice';
import ActuatorChanges from './ActuatorChanges';
import { MotorGeometry, PortField, ScalarField, ServoCalibration } from './ActuatorFields';
import OutputMap from './OutputMap';
import ActuatorTestPanel from './ActuatorTestPanel';
import { useActuatorTest } from './useActuatorTest';
import { useActuatorPreview } from './useActuatorPreview';
import './ActuatorPanel.css';

const ActuatorCanvas = lazy(() => import('./ActuatorCanvas'));
const EMPTY_VALUES: ActuatorValues = {}, EMPTY_PREVIEW: Record<number, number> = {};
export default function ActuatorPanel({ device }: { device: ParameterDevice }) {
  const { sessionId, source, generation, params, batch, busy, loading, live, peerConnected, peerConnectedAtMs } = device;
  const peerId = source?.peerId, systemId = source?.systemId, componentId = source?.componentId;
  const identity = useMemo(() => systemId === undefined || componentId === undefined ? null
    : { sessionId, generation, peerId, peerConnectedAtMs, systemId, componentId }, [sessionId, generation, peerId, peerConnectedAtMs, systemId, componentId]);
  const staged = useDeviceHandoffStore(state => sessionDraft(state, 'actuator', sessionId, generation));
  const preview = staged && identity && sameDeviceIdentity(staged.identity, identity) ? staged : undefined;
  const target = source?.key ?? '';
  const draft = useSessionStore(state => state.configurationBySession[sessionId]?.targets[target]);
  const sync = useSessionStore(state => state.syncActuatorDraft);
  const snapshot = useMemo(() => actuatorSnapshot(params), [params]);
  const active = parameterBatchActive(batch);
  useEffect(() => {
    if (target && snapshot.missing.length === 0 && !loading && !active) sync(sessionId, target, snapshot.values, snapshot.signature, generation);
  }, [active, generation, loading, sessionId, snapshot, sync, target]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(timer); }, []);
  const updateView = useCallback((patch: Parameters<ReturnType<typeof useSessionStore.getState>['updateActuatorView']>[2]) => useSessionStore.getState().updateActuatorView(sessionId, target, patch), [sessionId, target]);
  const select = useCallback((selected: ActuatorSelection) => updateView({ selected }), [updateView]);
  const edit = useCallback((patch: ActuatorValues) => useSessionStore.getState().editActuatorDraft(sessionId, target, patch), [sessionId, target]);
  const values = useMemo(() => ({ ...draft?.base, ...snapshot.values, ...draft?.edits }), [draft?.base, draft?.edits, snapshot.values]);
  const config = useMemo(() => actuatorConfiguration(values), [values]);
  const owners = useMemo(() => activeSelections(config), [config]);
  const selected = owners.find(owner => sameActuator(owner, draft?.selected ?? null)) ?? owners[0] ?? null;
  const report = device.definitions?.actuatorCapabilities;
  const capabilities = report?.state === 'ready' ? report.value ?? undefined : undefined;
  const capabilitiesMessage = report?.message ?? 'Read device output capabilities before saving.';
  const rates = useMemo(() => dshotOptions(params), [params]);
  const edits = draft?.edits ?? EMPTY_VALUES;
  const issues = useMemo(() => validateActuators(values, edits, capabilities, params), [capabilities, edits, params, values]);
  const conflicts = useMemo(() => Object.keys(edits).map(Number).filter(id => snapshot.values[id] !== undefined
    && !sameActuatorValue(id, draft?.base[id], snapshot.values[id]) && !sameActuatorValue(id, edits[id], snapshot.values[id])), [draft?.base, edits, snapshot.values]);
  const targets = draft?.preview ?? EMPTY_PREVIEW;
  const [motors, setMotors] = useState<Record<number, number>>({});
  const [loadedPreview, setLoadedPreview] = useState(false);
  const angles = useActuatorPreview(config, targets);
  const layout = useMemo(() => resolveActuatorLayout(config, angles), [angles, config]);
  const changeCount = Object.keys(edits).length;
  const heartbeat = source?.heartbeat;
  const disarmed = Boolean(heartbeat && heartbeat.baseMode != null && !heartbeat.armed && now - heartbeat.lastSeenMs < 3000);
  const complete = snapshot.missing.length === 0 && draft?.signature === snapshot.signature && draft.generation === generation;
  const block = !live || !peerConnected ? 'Connect to save' : !disarmed ? heartbeat?.armed ? 'Disarm to save' : 'Waiting for heartbeat'
    : busy ? 'Parameter operation in progress' : !complete ? 'Read complete parameter definitions' : !capabilities || !device.definitions?.metadataHash ? capabilitiesMessage : conflicts.length ? 'Review changed device values' : issues.length ? 'Resolve configuration issues' : '';
  const testValues = useMemo(() => actuatorTestValues(config, motors, targets), [config, motors, targets]);
  let testBlock = '';
  if (!live || !peerConnected) testBlock = 'Connect to send test targets';
  else if (!disarmed) testBlock = 'Disarm the vehicle to send test targets';
  else if (busy) testBlock = 'Finish the parameter operation before testing';
  else if (!complete) testBlock = 'Read actuator configuration before testing';
  else if (changeCount || conflicts.length) testBlock = 'Save or discard configuration changes before sending';
  else if (issues.length) testBlock = 'Resolve configuration issues before sending';
  else if (!(testValues.motorMask || testValues.servoMask)) testBlock = 'Assign an output port to send test targets';
  const test = useActuatorTest(source ? { sessionId, generation, peerId: source.peerId, systemId: source.systemId, componentId: source.componentId } : null, testValues, testBlock);
  const { sending, error: testError } = test;
  useEffect(() => {
    if (identity) return reportActuatorView({ identity, sending, blocked: testBlock, error: testError });
  }, [identity, sending, testBlock, testError]);
  const disabled = busy || !complete || test.sending;
  const resetTests = () => { setMotors({}); updateView({ preview: {} }); setLoadedPreview(false); };
  const previewChanged = preview && preview.configurationSignature !== `${snapshot.signature}\n${JSON.stringify(snapshot.values)}`;
  const loadPreview = () => {
    if (!preview || sending || !complete || previewChanged || changeCount || busy) return;
    try {
      requireDevice(preview.identity, undefined, 'actuator');
      if (!consumeSessionDraft(preview)) return;
      device.setSourceChoice(target);
      setMotors(preview.motors);
      updateView({ preview: preview.servos });
      setLoadedPreview(true);
    } catch (error) {
      useSessionStore.getState().setSessionWorkspaceError(sessionId, String(error));
    }
  };
  const progressCount = batch?.items.filter(item => ['saved', 'verified'].includes(item.state)).length ?? 0;
  const progressText = batch?.state === 'checking' ? 'Checking current values…' : batch?.state === 'verifying' ? 'Verifying saved values…' : `Saving ${progressCount} / ${batch?.items.length ?? 0}`;
  const submit = async () => {
    if (!draft || !source || block || !changeCount || test.sending) return;
    const batchId = crypto.randomUUID();
    const writes = Object.entries(edits).map(([id, value]) => ({ parameterId: Number(id), value }));
    const started: ParameterBatchProgress = { sessionId, peerId: source.peerId, systemId: source.systemId, componentId: source.componentId,
      batchId, state: 'checking', timestampMs: Date.now(), items: writes.map(item => ({ ...item, name: ACTUATOR_FIELD_BY_ID.get(item.parameterId)!.name, state: 'pending' })) };
    useSessionStore.getState().applyParameterBatches([started]);
    try { await saveParameterBatch(sessionId, source, batchId, ACTUATOR_FIELDS.map(field => ({ parameterId: field.id, value: snapshot.values[field.id] })), writes, device.definitions?.metadataHash ?? undefined); }
    catch (error) {
      if ((useSessionStore.getState().sessionGenerationById[sessionId] ?? 0) === generation) useSessionStore.getState().applyParameterBatches([{ ...started, state: 'failed', message: String(error), timestampMs: Date.now() }]);
    }
  };
  const stop = () => { if (batch && source) void cancelParameterBatch(sessionId, source.peerId, batch.batchId).catch(error => useSessionStore.getState().setSessionWorkspaceError(sessionId, String(error))); };
  const fieldProps = { values, onChange: edit, disabled };
  const statusText = active ? progressText : loading ? device.activity?.message ?? 'Reading parameters…'
    : batch?.message ?? (!live ? 'Offline · local draft' : !disarmed ? block : batch?.state === 'complete' ? 'Saved and verified' : '');
  return <div className="actuator-workspace flex h-full min-h-0 flex-col bg-slate-950 text-slate-200">
    <ConfigurationToolbar status={<>
      <span className="text-slate-500">{config.motors.length} motors · {config.servos.length} servos{capabilities ? ` · ${capabilities.ports.length} ports` : ''}</span>
      {statusText && <span className={batch?.state === 'failed' && !loading ? 'text-amber-400' : ''}>{statusText}</span>}
      {!loading && !capabilities && <span className="text-amber-400">{capabilitiesMessage}</span>}
      {draft?.needsRestart && <span className="text-amber-400">Output settings require restart</span>}
    </>}>
      {device.sources.length > 1 && <select aria-label="Configuration device" className="h-8 max-w-44 rounded-md border border-slate-700 bg-slate-900 px-2 text-xs" value={source?.key ?? ''} onChange={event => device.setSourceChoice(event.target.value)}>{device.sources.map(source => <option key={source.key} value={source.key}>{source.label}</option>)}</select>}
      {draft && <ConfigurationMenu label="Configuration changes" width={430} button={<span className={`text-xs ${issues.length || conflicts.length ? 'text-amber-400' : 'text-slate-400'}`}>{changeCount ? `${changeCount} changed` : 'Changes'}{issues.length + conflicts.length > 0 ? ` · ${issues.length + conflicts.length} issues` : ''}</span>} className="inline-flex h-8 items-center rounded-md px-2 hover:bg-slate-800">
        {close => <ActuatorChanges sessionId={sessionId} target={target} draft={draft} current={snapshot.values} conflicts={conflicts} issues={issues} batch={batch} disabled={disabled} onSelect={select} close={close} />}
      </ConfigurationMenu>}
      <button type="button" aria-label="Read actuator configuration" title="Read configuration" disabled={busy || !live || !peerConnected || test.sending} onClick={() => void device.refresh()} className={CONFIGURATION_ICON_BUTTON}><RefreshCw size={15} className={loading ? 'animate-spin' : ''} /></button>
      <ConfigurationMenu label="Output settings" width={330} button={<MoreHorizontal size={17} />} className={CONFIGURATION_ICON_BUTTON}>
        {close => <div className="text-xs">
          <div className="grid grid-cols-2 gap-3"><ScalarField {...fieldProps} id={COMMON_FIELDS.motorCount.id} /><ScalarField {...fieldProps} id={COMMON_FIELDS.servoCount.id} /></div>
          <div className="actuator-field"><label className="actuator-field-label" htmlFor="actuator-dshot">DShot rate</label><select id="actuator-dshot" className="actuator-select" value={String(values[COMMON_FIELDS.dshot.id] ?? '')} disabled={disabled || !rates.length} onChange={event => edit({ [COMMON_FIELDS.dshot.id]: Number(event.target.value) })}>
            {!rates.some(rate => rate.value === values[COMMON_FIELDS.dshot.id]) && <option value={String(values[COMMON_FIELDS.dshot.id] ?? '')} disabled>{rates.length ? 'Choose a supported rate…' : 'Device options unavailable'}</option>}
            {rates.map(rate => <option key={rate.value} value={rate.value}>{rate.label}</option>)}
          </select></div>
          <ScalarField {...fieldProps} id={COMMON_FIELDS.updateRate.id} /><ScalarField {...fieldProps} id={COMMON_FIELDS.timeout.id} />
          <button type="button" className="mt-5 text-xs text-slate-400 hover:text-slate-200 disabled:opacity-40" disabled={disabled || !changeCount} onClick={() => { useSessionStore.getState().resetActuatorDraft(sessionId, target, snapshot.values); close(); }}>Discard local changes</button>
        </div>}
      </ConfigurationMenu>
      {active ? <Button size="sm" onClick={stop} icon={<Square size={12} />}>Stop save</Button>
        : <Button variant="primary" size="sm" onClick={() => void submit()} disabled={Boolean(block) || !changeCount || test.sending} title={block || 'Save changed parameters'} icon={<Check size={13} />}>Save changes</Button>}
    </ConfigurationToolbar>
    {!draft ? <div className="flex flex-1 items-center justify-center p-8 text-center text-sm text-slate-500">{!live ? 'Connect a MAVLink device to configure its actuators.' : !source ? 'Waiting for a vehicle heartbeat…' : loading ? 'Reading actuator configuration…' : 'This device does not expose compatible Flying Hammer actuator parameters.'}</div> : <div className="actuator-content min-h-0 flex-1">
      <section className="actuator-scene flex min-h-0 min-w-0 flex-col">
        <div className="flex shrink-0 items-center justify-between px-5 pt-4"><div className="inline-flex gap-1 rounded-lg border border-slate-800 bg-slate-900 p-0.5">
          {(['layout', 'outputs'] as const).map(view => <button type="button" key={view} aria-pressed={draft.view === view} onClick={() => updateView({ view })} className={`rounded-md px-3 py-1 text-2xs ${draft.view === view ? 'bg-slate-700 text-slate-100' : 'text-slate-500'}`}>{view === 'layout' ? 'Layout' : 'Outputs'}</button>)}
        </div></div>
        {draft.view === 'outputs' ? <OutputMap capabilities={capabilities} config={config} selected={selected} onSelect={select} disabled={disabled} onAssign={port => selected && edit(assignActuatorPort(values, selected, port, capabilities?.limits.exclusivePorts))} />
          : <Suspense fallback={<div className="flex flex-1 items-center justify-center text-xs text-slate-500">Loading 3D view…</div>}><ActuatorCanvas config={config} layout={layout} selection={selected} motorValues={motors} onSelect={select} /></Suspense>}
        {owners.length === 0 && <div className="px-5 pb-5 text-xs text-slate-500">No enabled outputs. Set motor and servo counts in Output settings.</div>}
        {snapshot.missing.length > 0 && !loading && <p role="alert" className="px-5 pb-4 text-xs text-amber-400">Missing or incompatible parameters: {snapshot.missing.slice(0, 3).join(', ')}{snapshot.missing.length > 3 ? ` (+${snapshot.missing.length - 3})` : ''}</p>}
        {preview && <OperatorDraftReview clientName={preview.clientName} action="Load test preview" onApply={loadPreview}
          disabled={!complete || sending || Boolean(previewChanged) || Boolean(changeCount) || busy}
          detail={previewChanged ? 'Device configuration changed' : 'Actuator test preview'}
          text={[
            ...Object.entries(preview.motors).map(([index, value]) => `M${Number(index) + 1} · ${value * 100}%`),
            ...Object.entries(preview.servos).map(([index, value]) => `S${Number(index) + 1} · ${value}°`),
          ].join('\n')} onDismiss={() => consumeSessionDraft(preview)} />}
        {owners.length > 0 && <ActuatorTestPanel config={config} motors={motors} targets={targets} angles={angles} requireTrustedStart={loadedPreview}
          onMotor={(index, value) => setMotors(previous => ({ ...previous, [index]: value }))}
          onServo={(index, value) => updateView({ preview: { ...targets, [index]: value } })}
          onSelect={select} onReset={resetTests} sending={test.sending} blocked={testBlock} error={test.error} onToggle={test.toggle} />}
      </section>
      <aside className="actuator-detail plot-scrollbar min-h-0 overflow-y-auto border-l border-slate-800 bg-slate-900/30 p-5" aria-label="Actuator details">
        {selected ? <>
          <div className="flex items-center gap-3"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-700/50 bg-emerald-500/10 font-mono text-xs text-emerald-300">{actuatorCode(selected)}</span>
            <select aria-label="Selected actuator" className="min-w-0 flex-1 bg-transparent text-sm font-medium text-slate-200 outline-none" value={`${selected.kind}:${selected.index}`} onChange={event => { const owner = owners.find(owner => `${owner.kind}:${owner.index}` === event.target.value); if (owner) select(owner); }}>
              {owners.map(owner => <option key={`${owner.kind}:${owner.index}`} value={`${owner.kind}:${owner.index}`}>{actuatorName(owner)}</option>)}
            </select></div>
          <PortField {...fieldProps} owner={selected} config={config} capabilities={capabilities} />
          {selected.kind === 'motor' ? <MotorGeometry {...fieldProps} index={selected.index} servoCount={config.servos.length} />
            : <ServoCalibration {...fieldProps} index={selected.index} config={config} capabilities={capabilities} />}
          {issues.filter(issue => issue.fieldIds.some(id => sameActuator(ACTUATOR_FIELD_BY_ID.get(id)?.owner ?? null, selected))).map((issue, i) => <p key={i} role="alert" className="mt-3 text-2xs leading-4 text-amber-400">{issue.message}</p>)}
        </> : <p className="text-xs text-slate-500">Enable an output to edit its configuration.</p>}
      </aside>
    </div>}
  </div>;
}
