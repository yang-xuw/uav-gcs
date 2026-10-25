import { useCallback, useMemo } from 'react';
import { RADIO_CHANNEL_COUNT, RADIO_FIELDS, type RadioDraft } from '../../../../../models/mavlink/hammer/radio';
import { validateRadio } from '../../../../../services/mavlink/hammer/radio/configuration';
import { radioMessage, radioTelemetry } from '../../../../../services/mavlink/common/radioTelemetry';
import { useSessionStore } from '../../../../../store/useSessionStore';
import type { ParameterDevice } from '../../common/parameters/useParameterDevice';
import { useConfigurationEditor } from '../configuration/useConfigurationEditor';

export function useRadioConfiguration(device: ParameterDevice) {
  const { sessionId, source, live, peerConnected } = device, target = source?.key ?? '';
  const draft = useSessionStore(state => state.radioConfigurationBySession[sessionId]?.targets[target]);
  const sync = useSessionStore(state => state.syncRadioDraft);
  const editDraft = useSessionStore(state => state.editRadioDraft);
  const resetDraft = useSessionStore(state => state.resetRadioDraft);
  const resolveConflict = useSessionStore(state => state.resolveRadioConflict);
  const editor = useConfigurationEditor(device, RADIO_FIELDS, draft, { sync, editDraft, resetDraft, resolveConflict }, { label: 'radio configuration', validate: validateRadio });
  const message = useSessionStore(state => radioMessage(state.decodedGroupsBySession[sessionId], source));
  const telemetry = useMemo(() => radioTelemetry(message, live && peerConnected, editor.now, RADIO_CHANNEL_COUNT), [message, live, peerConnected, editor.now]);
  const updateView = useCallback((patch: Partial<Pick<RadioDraft, 'view' | 'modeEditor' | 'needsRestart'>>) => useSessionStore.getState().updateRadioView(sessionId, target, patch), [sessionId, target]);
  return { ...editor, telemetry, updateView };
}
