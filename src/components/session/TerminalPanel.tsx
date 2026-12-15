import { RawFrameBuffer } from '../../data/RawFrameBuffer';
import { useMemo } from 'react';
import type { RawFrameEvent } from '../../models/session';
import { sendSessionBytes } from '../../services/SessionBridge';
import { matchesPeerFilter } from '../../store/session/peerFilters';
import { useSessionStore } from '../../store/useSessionStore';
import TerminalView from './terminal/TerminalView';
import { decodeTerminalFrameBytes } from './terminalBytes';

const frameId = (frame: RawFrameEvent) => frame.frameId;

export default function TerminalPanel({ sessionId }: { sessionId: string; }) {
  const frames = useSessionStore(state => state.rawFramesBySession[sessionId] ?? RawFrameBuffer.empty);
  const peerId = useSessionStore(state => state.selectedPeerBySession[sessionId] ?? null);
  const status = useSessionStore(state => state.sessionStatusById[sessionId] ?? 'idle');
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  const startedAtMs = useSessionStore(state => state.sessionStartedAtMsById[sessionId] ?? 0);
  const setError = useSessionStore(state => state.setSessionWorkspaceError);
  const select = useMemo(() => RawFrameBuffer.select(frame => frame.direction === 'rx' && matchesPeerFilter(frame.peerId, peerId)), [peerId]);
  const received = useMemo(() => select(frames), [frames, select]);
  const reportError = (error: unknown) => setError(sessionId, `Terminal send failed: ${error instanceof Error ? error.message : String(error)}`);
  return <div className="flex h-full min-h-0 flex-col">
    <div className="min-h-0 flex-1">
      <TerminalView streamKey={JSON.stringify([sessionId, generation, startedAtMs, peerId])}
        enabled={status === 'connected'} items={received} itemId={frameId} itemBytes={decodeTerminalFrameBytes}
        onInput={bytes => sendSessionBytes(sessionId, bytes)} onError={reportError} />
    </div>
  </div>;
}
