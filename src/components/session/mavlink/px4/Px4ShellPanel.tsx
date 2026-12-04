import { RotateCcw, SquareTerminal } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { parameterSourceKey } from '../../../../models/parameters';
import type { MavlinkShellOutput } from '../../../../models/session';
import {
  authorizeShellView, closeShellView, consumeSessionDraft, reportShellView, sameDeviceIdentity, sessionDraft, useDeviceHandoffStore, type ShellDraft,
} from '../../../../services/automation/deviceHandoffs';
import { requireDevice, type DeviceIdentity } from '../../../../services/automation/deviceTarget';
import { openMavlinkShell } from '../../../../services/mavlink/px4/shell';
import { EMPTY_SESSION_PEERS } from '../../../../store/session/defaults';
import { appendAppLog } from '../../../../store/useAppLogStore';
import { useSessionStore } from '../../../../store/useSessionStore';
import TerminalView from '../../terminal/TerminalView';
import OperatorDraftReview from '../../shared/OperatorDraftReview';
import { useVehicleTargets } from '../useVehicleTargets';

const EMPTY_OUTPUT: MavlinkShellOutput[] = [];
const outputId = (output: MavlinkShellOutput) => `${output.shellId}:${output.sequence}`;
const outputBytes = (output: MavlinkShellOutput) => Uint8Array.from(output.data);
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const textEncoder = new TextEncoder();

function ShellConnection({ target, draft, onRestart }: { target: DeviceIdentity; draft?: ShellDraft; onRestart: () => void; }) {
  const { sessionId, generation, peerId, peerConnectedAtMs, systemId, componentId } = target;
  const [shellId] = useState(() => crypto.randomUUID());
  const connectionRef = useRef<ReturnType<typeof openMavlinkShell> | null>(null);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [slowResponse, setSlowResponse] = useState(false);
  const output = useSessionStore(state => state.mavlinkShellOutputBySession[sessionId] ?? EMPTY_OUTPUT);
  const items = useMemo(() => output.filter(item => item.shellId === shellId), [output, shellId]);

  useEffect(() => {
    reportShellView({ identity: { sessionId, generation, peerId, peerConnectedAtMs, systemId, componentId }, shellId, opened, error });
    return () => closeShellView(sessionId, shellId);
  }, [sessionId, generation, peerId, peerConnectedAtMs, systemId, componentId, shellId, opened, error]);

  useEffect(() => {
    let disposed = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const shell = openMavlinkShell({ sessionId, generation, peerId, systemId, componentId }, shellId);
    connectionRef.current = shell;
    void shell.opened.then(active => {
      if (disposed || !active) return;
      setOpened(true);
      timeout = setTimeout(() => setSlowResponse(true), 6000);
    }).catch((reason: unknown) => { if (!disposed) setError(message(reason)); });
    return () => {
      disposed = true;
      clearTimeout(timeout);
      void shell.close().catch((reason: unknown) => appendAppLog({
        level: 'warn', scope: `session:${sessionId}`, message: `Could not release PX4 shell: ${message(reason)}`,
      }));
    };
  }, [sessionId, generation, peerId, systemId, componentId, shellId]);

  const sendDraft = () => {
    if (!draft?.text || !opened || error || !sameDeviceIdentity(draft.identity, target)) return;
    try {
      requireDevice(draft.identity, undefined, 'shell');
      if (!consumeSessionDraft(draft)) return;
      const bytes = Array.from(textEncoder.encode(draft.text.replace(/\r\n?/g, '\n')));
      void connectionRef.current?.write(bytes).catch(reason => setError(message(reason)));
    } catch (reason) {
      setError(message(reason));
    }
  };

  const awaitingResponse = opened && items.length === 0;
  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex min-h-10 shrink-0 items-center gap-3 border-b border-slate-800 bg-slate-900 px-3 text-xs">
      <span className="font-medium text-slate-200">PX4 NSH</span>
      <span className="text-slate-500">System {systemId} · Component {componentId}</span>
      <span role="status" className={`ml-auto ${error ? 'text-red-400' : 'text-slate-400'}`}>
        {error ? 'Shell unavailable' : !opened ? 'Opening shell…' : awaitingResponse ? 'Waiting for NSH…' : 'Connected'}
      </span>
      <button type="button" title="Restart shell" aria-label="Restart shell" disabled={!opened && !error}
        onClick={onRestart}
        className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-40">
        <RotateCcw size={14} />
      </button>
    </div>
    {(error || (awaitingResponse && slowResponse)) && <div role="alert" className="border-b border-slate-800 bg-slate-900 px-3 py-2 text-xs text-amber-400">
      {error ?? 'No NSH response yet. Check that the PX4 firmware supports MAVLink shell, then restart the shell.'}
    </div>}
    {draft && draft.text !== null && <OperatorDraftReview clientName={draft.clientName} text={JSON.stringify(draft.text)}
      action="Send draft" disabled={!opened || Boolean(error)} onApply={sendDraft} onDismiss={() => consumeSessionDraft(draft)} />}
    <div className="min-h-0 flex-1">
      <TerminalView streamKey={shellId} enabled={opened && !error} convertEol
        items={opened ? items : EMPTY_OUTPUT} itemId={outputId} itemBytes={outputBytes}
        onInput={bytes => connectionRef.current?.write(bytes.map(byte => byte === 13 ? 10 : byte)) ?? Promise.resolve()}
        onError={reason => setError(message(reason))} />
    </div>
  </div>;
}

export default function Px4ShellPanel({ sessionId }: { sessionId: string; }) {
  const status = useSessionStore(state => state.sessionStatusById[sessionId]);
  const generation = useSessionStore(state => state.sessionGenerationById[sessionId] ?? 0);
  const pending = useDeviceHandoffStore(state => sessionDraft(state, 'shell', sessionId, generation));
  const review = useDeviceHandoffStore(state => state.shellReviewBySession[sessionId]);
  const selectedPeer = useSessionStore(state => state.selectedPeerBySession[sessionId] ?? null);
  const peers = useSessionStore(state => state.peersBySession[sessionId] ?? EMPTY_SESSION_PEERS);
  const devices = useVehicleTargets(sessionId);
  const [selectedVehicle, setSelectedVehicle] = useState('');
  const [attempt, setAttempt] = useState(0);
  const connectedPeers = peers.filter(peer => peer.connected);
  const needsPeer = !selectedPeer && connectedPeers.length > 1;
  const peerId = selectedPeer ?? (connectedPeers.length === 1 ? connectedPeers[0].peerId : undefined);
  const peerDisconnected = Boolean(peerId && !connectedPeers.some(peer => peer.peerId === peerId));
  const sources = devices.filter(source => source.peerId === peerId && source.heartbeat);
  const targets = sources.filter(source => source.family === 'px4');
  const needsLocalOpen = Boolean(review);
  const requested = review?.generation === generation ? review : pending?.identity;
  const preferred = requested?.peerId === peerId && requested ? targets.find(source => source.key === parameterSourceKey(requested)) : undefined;
  const vehicle = preferred ?? (targets.length === 1 ? targets[0] : targets.find(source => source.key === selectedVehicle));
  const target = vehicle && {
    sessionId, generation, peerId, systemId: vehicle.systemId, componentId: vehicle.componentId,
    peerConnectedAtMs: connectedPeers.find(peer => peer.peerId === peerId)?.connectedAtMs,
  };
  const draft = target && pending && sameDeviceIdentity(pending.identity, target) ? pending : undefined;
  const openReviewedShell = () => {
    if (!target || !review) return;
    try {
      requireDevice(target, undefined, 'shell');
      setSelectedVehicle(parameterSourceKey(target));
      authorizeShellView(review);
      if (draft && draft.text === null) consumeSessionDraft(draft);
    } catch (error) {
      useSessionStore.getState().setSessionWorkspaceError(sessionId, message(error));
    }
  };
  let unavailable: string | null = null;
  if (status !== 'connected') unavailable = 'Connect a MAVLink device to open PX4 NSH.';
  else if (needsPeer) unavailable = 'Select a client above to open its shell.';
  else if (peerDisconnected) unavailable = 'The selected client is disconnected.';
  else if (targets.length === 0) {
    const otherAutopilot = sources.some(source => {
      const autopilot = source.heartbeat?.autopilot;
      return Boolean(autopilot && !['MAV_AUTOPILOT_INVALID', '8'].includes(autopilot));
    });
    unavailable = otherAutopilot ? 'NSH is available for PX4 flight controllers.' : 'Waiting for a PX4 heartbeat…';
  }
  return <div className="flex h-full min-h-0 flex-col bg-slate-950">
    {!unavailable && targets.length > 1 && <label className="flex items-center gap-2 border-b border-slate-800 px-3 py-2 text-xs text-slate-400">
      Vehicle
      <select aria-label="Shell vehicle" value={vehicle?.key ?? ''} disabled={Boolean(preferred)} onChange={event => setSelectedVehicle(event.target.value)}
        className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200">
        <option value="">Select a PX4 vehicle…</option>
        {targets.map(source => <option key={source.key} value={source.key}>System {source.systemId} · Component {source.componentId}</option>)}
      </select>
    </label>}
    <div className="min-h-0 flex-1">
      {!unavailable && target && needsLocalOpen ? <div className="flex h-full flex-col justify-center gap-3">
        {draft ? <OperatorDraftReview clientName={draft.clientName} detail={vehicle?.label}
          text={draft.text === null ? '' : JSON.stringify(draft.text)} action="Open PX4 shell"
          onApply={openReviewedShell} onDismiss={() => consumeSessionDraft(draft)} />
          : <button type="button" className="self-center rounded border border-emerald-700 px-3 py-2 text-xs text-emerald-300"
              onClick={event => { if (event.nativeEvent.isTrusted) openReviewedShell(); }}>Open PX4 shell</button>}
      </div>
        : !unavailable && target ? <ShellConnection key={JSON.stringify([sessionId, generation, peerId, target.peerConnectedAtMs, target.systemId, target.componentId, attempt])}
          target={target} draft={draft} onRestart={() => setAttempt(value => value + 1)} />
        : <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-slate-500">
          <SquareTerminal size={28} /><span role="status">{unavailable ?? 'Select a PX4 vehicle to open its shell.'}</span>
        </div>}
    </div>
  </div>;
}
