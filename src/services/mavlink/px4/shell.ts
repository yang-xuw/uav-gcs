import { useSessionStore } from '../../../store/useSessionStore';
import { sendSessionProtocolCommand } from '../../SessionBridge';

export interface MavlinkShellTarget {
  sessionId: string;
  generation: number;
  peerId?: string;
  peerConnectedAtMs?: number;
  systemId: number;
  componentId: number;
}

// Serialize opening, typing and closing, including React effect replay and quick tab switches.
const queues = new Map<string, Promise<void>>();
function enqueue<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
  const result = (queues.get(sessionId) ?? Promise.resolve()).then(operation);
  const tail = result.then(() => { }, () => { });
  queues.set(sessionId, tail);
  void tail.then(() => { if (queues.get(sessionId) === tail) queues.delete(sessionId); });
  return result;
}

function isConnected(target: MavlinkShellTarget): boolean {
  const state = useSessionStore.getState();
  return state.sessionStatusById[target.sessionId] === 'connected'
    && (state.sessionGenerationById[target.sessionId] ?? 0) === target.generation
    && (!target.peerId || Boolean(state.peersBySession[target.sessionId]?.some(peer => peer.peerId === target.peerId && peer.connected
      && (target.peerConnectedAtMs === undefined || target.peerConnectedAtMs === peer.connectedAtMs))));
}

function shellCommand(target: MavlinkShellTarget, shellId: string, name: string, payload: Record<string, unknown> = {}) {
  return sendSessionProtocolCommand({
    sessionId: target.sessionId, generation: target.generation, peerId: target.peerId, commandId: `mavlink.shell.${name}`,
    payload: { shellId, systemId: target.systemId, componentId: target.componentId,
      ...(target.peerConnectedAtMs === undefined ? {} : { peerConnectedAtMs: target.peerConnectedAtMs }),
      ...payload },
  });
}

async function writeChunks(target: MavlinkShellTarget, shellId: string, bytes: number[], active: () => boolean) {
  // Bound each worker request while allowing larger pastes to progress in order.
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    if (!active()) return;
    await shellCommand(target, shellId, 'write', { bytes: bytes.slice(offset, offset + 4096) });
  }
}

export function openMavlinkShell(target: MavlinkShellTarget, shellId: string = crypto.randomUUID(), options: { exclusive?: boolean; signal?: AbortSignal; } = {}) {
  let disposed = false;
  let attempted = false;
  const opened = enqueue(target.sessionId, async () => {
    options.signal?.throwIfAborted();
    if (disposed || !isConnected(target)) return false;
    attempted = true;
    await shellCommand(target, shellId, 'open', options.exclusive ? { exclusive: true } : {});
    return true;
  });
  return {
    shellId, opened,
    write: (bytes: number[]) => enqueue(target.sessionId, () => writeChunks(target, shellId, bytes, () => {
      options.signal?.throwIfAborted();
      return !disposed && isConnected(target);
    })),
    close: () => {
      disposed = true;
      return enqueue(target.sessionId, async () => {
        if (attempted && isConnected(target)) await shellCommand(target, shellId, 'close');
      });
    },
  };
}

/** Writes into a shell opened elsewhere, such as the PX4 Shell panel, in order with its own input. */
export function writeMavlinkShell(target: MavlinkShellTarget, shellId: string, bytes: number[]): Promise<void> {
  return enqueue(target.sessionId, () => writeChunks(target, shellId, bytes, () => isConnected(target)));
}
