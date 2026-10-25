import { useCallback, useEffect, useMemo, useState } from 'react';
import { sameConfigurationValue, type ConfigurationIssue, type NamedConfigurationDraft, type NumericConfigurationField, type NumericConfigurationSnapshot, type ParameterValues } from '../../../../../models/mavlink/hammer/parameterConfiguration';
import { parameterBatchActive, type ParameterBatchProgress, type ParameterValue } from '../../../../../models/parameters';
import { numericConfigurationIssues, numericConfigurationSnapshot } from '../../../../../services/mavlink/hammer/parameters/numericConfiguration';
import { cancelParameterBatch, saveParameterBatch } from '../../../../../services/SessionBridge';
import { useSessionStore } from '../../../../../store/useSessionStore';
import type { ParameterDevice } from '../../common/parameters/useParameterDevice';

interface ConfigurationActions<K extends string> {
  sync: (sessionId: string, target: string, snapshot: NumericConfigurationSnapshot<K>, generation: number) => void;
  editDraft: (sessionId: string, target: string, patch: ParameterValues) => void;
  resetDraft: (sessionId: string, target: string, snapshot: NumericConfigurationSnapshot<K>, generation: number) => void;
  resolveConflict: (sessionId: string, target: string, id: number, value: ParameterValue, keepEdit: boolean) => void;
}
const EMPTY_VALUES: ParameterValues = {};
export function useConfigurationEditor<K extends string, D extends NamedConfigurationDraft>(device: ParameterDevice, schema: Record<K, NumericConfigurationField>, draft: D | undefined,
  { sync, editDraft, resetDraft, resolveConflict }: ConfigurationActions<K>, options: {
    purpose?: 'configuration' | 'tuning'; label: string;
    validate?: (snapshot: NumericConfigurationSnapshot<K>, edits: ParameterValues) => ConfigurationIssue<K>[];
  }) {
  const { sessionId, source, generation, params, loading, busy, live, peerConnected } = device;
  const target = source?.key ?? '', purpose = options.purpose ?? 'configuration';
  const snapshot = useMemo(() => numericConfigurationSnapshot(schema, params, device.definitions?.metadataHash), [schema, params, device.definitions?.metadataHash]);
  const active = parameterBatchActive(device.batch);
  const readReady = !loading && params.length > 0 && device.activity?.state !== 'error';
  useEffect(() => { if (target && readReady && !active) sync(sessionId, target, snapshot, generation); }, [active, generation, readReady, sessionId, snapshot, sync, target]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 200); return () => clearInterval(timer); }, []);
  const edits = draft?.edits ?? EMPTY_VALUES;
  const values = useMemo(() => ({ ...snapshot.values, ...edits }), [snapshot.values, edits]);
  const validate = options.validate;
  const issues = useMemo(() => validate ? validate(snapshot, edits) : numericConfigurationIssues(schema, snapshot, edits), [schema, snapshot, edits, validate]);
  const conflicts = useMemo(() => Object.keys(edits).map(Number).filter(id => Object.hasOwn(snapshot.values, id)
    && !sameConfigurationValue(draft?.base[id], snapshot.values[id], draft?.fields[id]?.float32)
    && !sameConfigurationValue(edits[id], snapshot.values[id], draft?.fields[id]?.float32)), [draft, edits, snapshot.values]);
  const heartbeat = source?.heartbeat;
  const heartbeatReady = Boolean(heartbeat && heartbeat.baseMode != null && now - heartbeat.lastSeenMs < 3000);
  const targetReady = heartbeatReady && (purpose === 'tuning' || !heartbeat?.armed);
  const complete = readReady && draft?.signature === snapshot.signature && draft.generation === generation;
  const definitionChanged = Boolean(draft && draft.signature !== snapshot.signature && Object.keys(edits).length && readReady);
  const block = !live || !peerConnected ? `Connect to edit ${options.label}` : !targetReady ? heartbeatReady && heartbeat?.armed ? `Disarm to edit ${options.label}` : 'Waiting for heartbeat'
    : busy ? 'Parameter operation in progress' : definitionChanged ? 'Definitions changed. Discard edits to load the new definitions.'
      : !complete ? 'Read current parameter values' : conflicts.length ? 'Review changed device values' : issues.length ? 'Resolve configuration issues' : '';
  const disabled = busy || !complete || !live || !peerConnected || !targetReady;
  const edit = useCallback((key: K, value: ParameterValue) => {
    const { param, error } = snapshot.bindings[key];
    if (!disabled && !error && !param?.metadata?.readOnly && param?.parameterId !== undefined) editDraft(sessionId, target, { [param.parameterId]: value });
  }, [disabled, editDraft, sessionId, snapshot, target]);
  const reset = () => { if (readReady && !busy) resetDraft(sessionId, target, snapshot, generation); };
  const resolve = (id: number, value: ParameterValue, keepEdit: boolean) => resolveConflict(sessionId, target, id, value, keepEdit);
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
    try { await saveParameterBatch(sessionId, source, batchId, baseline, writes, device.definitions?.metadataHash ?? undefined, purpose); }
    catch (error) {
      if ((useSessionStore.getState().sessionGenerationById[sessionId] ?? 0) === generation) useSessionStore.getState().applyParameterBatches([{ ...started, state: 'failed', message: String(error), timestampMs: Date.now() }]);
    }
  };
  const stop = () => { if (batch && source) void cancelParameterBatch(sessionId, source.peerId, batch.batchId).catch(error => useSessionStore.getState().setSessionWorkspaceError(sessionId, String(error))); };
  return { device, target, draft, schema, snapshot, values, edits, issues, conflicts, now, block, disabled, readReady, definitionChanged,
    edit, reset, resolveConflict: resolve, batch, saving, submit, stop };
}
export type ConfigurationEditor = ReturnType<typeof useConfigurationEditor>;
