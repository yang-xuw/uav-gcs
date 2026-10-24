import { useCallback, useEffect, useMemo, useState } from 'react';
import { sameConfigurationValue, type ParameterValues } from '../../../../models/parameterConfiguration';
import { parameterBatchActive, type ParameterBatchProgress, type ParameterValue } from '../../../../models/parameters';
import type { RadioDraft, RadioKey } from '../../../../models/radio';
import { radioSnapshot, validateRadio } from '../../../../services/radio/configuration';
import { radioMessage, radioTelemetry } from '../../../../services/radio/telemetry';
import { cancelParameterBatch, saveParameterBatch } from '../../../../services/SessionBridge';
import { useSessionStore } from '../../../../store/useSessionStore';
import type { ParameterDevice } from '../parameters/useParameterDevice';

const EMPTY_VALUES: ParameterValues = {};
export function useRadioConfiguration(device: ParameterDevice) {
  const { sessionId, source, generation, params, loading, busy, live, peerConnected } = device;
  const target = source?.key ?? '';
  const draft = useSessionStore(state => state.radioConfigurationBySession[sessionId]?.targets[target]);
  const sync = useSessionStore(state => state.syncRadioDraft);
  const snapshot = useMemo(() => radioSnapshot(params, device.definitions?.metadataHash), [params, device.definitions?.metadataHash]);
  const active = parameterBatchActive(device.batch);
  const readReady = !loading && !device.requesting && params.length > 0 && device.activity?.state !== 'error';
  useEffect(() => { if (target && readReady && !active) sync(sessionId, target, snapshot, generation); }, [active, generation, readReady, sessionId, snapshot, sync, target]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 200); return () => clearInterval(timer); }, []);
  const message = useSessionStore(state => radioMessage(state.decodedGroupsBySession[sessionId], source));
  const telemetry = useMemo(() => radioTelemetry(message, live && peerConnected, now), [message, live, peerConnected, now]);
  const edits = draft?.edits ?? EMPTY_VALUES;
  const values = useMemo(() => ({ ...snapshot.values, ...edits }), [snapshot.values, edits]);
  const issues = useMemo(() => validateRadio(snapshot, edits), [snapshot, edits]);
  const conflicts = useMemo(() => Object.keys(edits).map(Number).filter(id => Object.hasOwn(snapshot.values, id)
    && !sameConfigurationValue(draft?.base[id], snapshot.values[id], draft?.fields[id]?.float32)
    && !sameConfigurationValue(edits[id], snapshot.values[id], draft?.fields[id]?.float32)), [draft, edits, snapshot.values]);
  const heartbeat = source?.heartbeat;
  const disarmed = Boolean(heartbeat && heartbeat.baseMode != null && !heartbeat.armed && now - heartbeat.lastSeenMs < 3000);
  const complete = readReady && draft?.signature === snapshot.signature && draft.generation === generation;
  const definitionChanged = Boolean(draft && draft.signature !== snapshot.signature && Object.keys(edits).length && readReady);
  const block = !live || !peerConnected ? 'Connect to edit radio configuration' : !disarmed ? heartbeat?.armed ? 'Disarm to edit radio configuration' : 'Waiting for heartbeat'
    : busy ? 'Parameter operation in progress' : definitionChanged ? 'Definitions changed. Discard edits to load the new definitions.'
      : !complete ? 'Read current parameter values' : conflicts.length ? 'Review changed device values' : issues.length ? 'Resolve configuration issues' : '';
  const disabled = busy || !complete || !live || !peerConnected || !disarmed;
  const updateView = useCallback((patch: Partial<Pick<RadioDraft, 'view' | 'modeEditor' | 'needsRestart'>>) => useSessionStore.getState().updateRadioView(sessionId, target, patch), [sessionId, target]);
  const edit = useCallback((key: RadioKey, value: ParameterValue) => {
    const { param, error } = snapshot.bindings[key];
    if (!disabled && !error && !param?.metadata?.readOnly && param?.parameterId !== undefined) useSessionStore.getState().editRadioDraft(sessionId, target, { [param.parameterId]: value });
  }, [disabled, sessionId, snapshot, target]);
  const reset = () => { if (readReady && !busy) useSessionStore.getState().resetRadioDraft(sessionId, target, snapshot, generation); };
  const batch = device.batch?.batchId === draft?.lastBatch?.batchId ? device.batch : draft?.lastBatch;
  const saving = parameterBatchActive(batch);
  const submit = async () => {
    if (block || !draft || !source || !Object.keys(edits).length) return;
    const batchId = crypto.randomUUID();
    const writes = Object.entries(edits).map(([id, value]) => ({ parameterId: Number(id), value }));
    const baseline = Object.entries(snapshot.values).map(([id, value]) => ({ parameterId: Number(id), value }));
    const started: ParameterBatchProgress = { sessionId, peerId: source.peerId, systemId: source.systemId, componentId: source.componentId,
      batchId, state: 'checking', timestampMs: Date.now(), items: writes.map(item => ({ ...item, name: snapshot.fields[item.parameterId].name, state: 'pending' })) };
    useSessionStore.getState().applyParameterBatches([started]);
    try { await saveParameterBatch(sessionId, source, batchId, baseline, writes, device.definitions?.metadataHash ?? undefined); }
    catch (error) {
      if ((useSessionStore.getState().sessionGenerationById[sessionId] ?? 0) === generation) useSessionStore.getState().applyParameterBatches([{ ...started, state: 'failed', message: String(error), timestampMs: Date.now() }]);
    }
  };
  const stop = () => { if (batch && source) void cancelParameterBatch(sessionId, source.peerId, batch.batchId).catch(error => useSessionStore.getState().setSessionWorkspaceError(sessionId, String(error))); };
  return { device, target, draft, snapshot, values, edits, issues, conflicts, telemetry, block, disabled, readReady, definitionChanged,
    updateView, edit, reset, batch, saving, submit, stop };
}
export type RadioConfiguration = ReturnType<typeof useRadioConfiguration>;
