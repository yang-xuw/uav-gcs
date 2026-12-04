import { RawFrameBuffer } from '../../data/RawFrameBuffer';
import { useMemo } from 'react';
import type { RawFrameEvent } from '../../models/session';
import { authorizeTerminalView, consumeSessionDraft, sessionDraft, useDeviceHandoffStore } from '../../services/automation/deviceHandoffs';
import { requireLiveSession } from '../../services/automation/deviceTarget';
import { sendSessionBytes } from '../../services/SessionBridge';
import { matchesPeerFilter } from '../../store/session/peerFilters';
import { useSessionStore } from '../../store/useSessionStore';
import TerminalView from './terminal/TerminalView';
import { decodeTerminalFrameBytes } from './terminalBytes';
import OperatorDraftReview from './shared/OperatorDraftReview';

const frameId = (frame: RawFrameEvent) => frame.frameId;
const textEncoder = new TextEncoder();

export default function TerminalPanel({ sessionId }: { sessionId: string; }) {
  const frames = useSessionStore(state => state.rawFramesBySession[sessionId] ?? RawFrameBuffer.empty);
  const peerId = useSessionStore(state => state.selectedPeerBySession[sessionId] ?? null);
  const status = useSessionStore(state => state.sessionStatusById[sessionId] ?? 'idle');
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  const kind = useSessionStore(state => state.sessionsById[sessionId]?.transport.kind);
  const startedAtMs = useSessionStore(state => state.sessionStartedAtMsById[sessionId] ?? 0);
  const setError = useSessionStore(state => state.setSessionWorkspaceError);
  const select = useMemo(() => RawFrameBuffer.select(frame => frame.direction === 'rx' && matchesPeerFilter(frame.peerId, peerId)), [peerId]);
  const received = useMemo(() => select(frames), [frames, select]);
  const draft = useDeviceHandoffStore(state => sessionDraft(state, 'terminal', sessionId, generation));
  const review = useDeviceHandoffStore(state => state.terminalReviewBySession[sessionId]);
  const reportError = (error: unknown) => setError(sessionId, `Terminal send failed: ${error instanceof Error ? error.message : String(error)}`);
  const enableReviewedInput = () => {
    if (!review) return;
    try {
      requireLiveSession({ sessionId, generation });
      authorizeTerminalView(review);
    } catch (error) {
      reportError(error);
    }
  };
  const sendDraft = () => {
    if (!draft) return;
    try {
      requireLiveSession(draft.identity);
      if (!consumeSessionDraft(draft)) return;
      authorizeTerminalView(draft.identity);
      void sendSessionBytes(sessionId, Array.from(textEncoder.encode(draft.text)), draft.identity.generation).catch(reportError);
    } catch (error) {
      reportError(error);
    }
  };
  return <div className="flex h-full min-h-0 flex-col">
    {draft && <OperatorDraftReview clientName={draft.clientName} text={JSON.stringify(draft.text)}
      detail={kind === 'tcp-server' || kind === 'udp' ? 'Sends to all connected peers' : undefined}
      action="Send draft" disabled={status !== 'connected'} onApply={sendDraft} onDismiss={() => consumeSessionDraft(draft)} />}
    {review && !draft && <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-3 py-2 text-xs">
      <span className="text-slate-400">Terminal input is paused.</span>
      <button type="button" disabled={status !== 'connected'} className="rounded border border-emerald-700 px-2 py-1 text-emerald-300 disabled:opacity-50"
        onClick={event => { if (event.nativeEvent.isTrusted) enableReviewedInput(); }}>Enable Terminal input</button>
    </div>}
    <div className="min-h-0 flex-1">
      <TerminalView streamKey={JSON.stringify([sessionId, generation, startedAtMs, peerId])}
        enabled={status === 'connected' && !review} items={received} itemId={frameId} itemBytes={decodeTerminalFrameBytes}
        onInput={bytes => sendSessionBytes(sessionId, bytes)} onError={reportError} />
    </div>
  </div>;
}
