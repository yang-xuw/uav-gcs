import { useCallback, useMemo } from 'react';
import { RADIO_FIELDS, type RadioDraft } from '../../../../models/radio';
import { validateRadio } from '../../../../services/radio/configuration';
import { radioMessage, radioTelemetry } from '../../../../services/radio/telemetry';
import { useSessionStore } from '../../../../store/useSessionStore';
import type { ParameterDevice } from '../parameters/useParameterDevice';
import { useConfigurationEditor } from '../parameters/useConfigurationEditor';

export function useRadioConfiguration(device: ParameterDevice) {
  const { sessionId, source, live, peerConnected } = device, target = source?.key ?? '';
  const draft = useSessionStore(state => state.radioConfigurationBySession[sessionId]?.targets[target]);
  const sync = useSessionStore(state => state.syncRadioDraft);
  const editDraft = useSessionStore(state => state.editRadioDraft);
  const resetDraft = useSessionStore(state => state.resetRadioDraft);
  const resolveConflict = useSessionStore(state => state.resolveRadioConflict);
  const editor = useConfigurationEditor(device, RADIO_FIELDS, draft, { sync, editDraft, resetDraft, resolveConflict }, { label: 'radio configuration', validate: validateRadio });
  const message = useSessionStore(state => radioMessage(state.decodedGroupsBySession[sessionId], source));
  const telemetry = useMemo(() => radioTelemetry(message, live && peerConnected, editor.now), [message, live, peerConnected, editor.now]);
  const updateView = useCallback((patch: Partial<Pick<RadioDraft, 'view' | 'modeEditor' | 'needsRestart'>>) => useSessionStore.getState().updateRadioView(sessionId, target, patch), [sessionId, target]);
  return { ...editor, telemetry, updateView };
}
