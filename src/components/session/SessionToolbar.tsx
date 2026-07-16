import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ChevronDown, FileText, MoreHorizontal, Pencil, Radio, Save, SendHorizontal, Users } from 'lucide-react';
import {
  EMPTY_RAW_FRAMES,
  EMPTY_SESSION_PEERS,
  useSessionStore,
} from '../../store/useSessionStore';
import { disconnectSession, connectSession } from '../../services/SessionBridge';
import { isSessionArchiveConfig, saveSessionArchiveForSession } from '../../services/SessionArchive';
import { appendAppLog } from '../../store/useAppLogStore';
import { requestConfirmation } from '../../store/useConfirmDialogStore';
import { showToast } from '../../store/useToastStore';
import type { SessionPeerInfo, TransportConfig } from '../../services/SessionBridge';
import { formatRepeatSendProgress } from './repeatSendUi';

interface Props {
  sessionId: string;
  onEdit?: () => void;
}

function formatPeerTime(timestampMs: number | undefined): string {
  if (!timestampMs) return 'never';
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function transportUsesPeers(transport: TransportConfig): boolean {
  return transport.kind === 'tcp-server' || transport.kind === 'udp';
}

function sortPeers(peers: SessionPeerInfo[]): SessionPeerInfo[] {
  return [...peers].sort((a, b) => {
    if (a.connected !== b.connected) return a.connected ? -1 : 1;
    return a.peerId.localeCompare(b.peerId, undefined, { numeric: true });
  });
}

function ConnectionHealth({ sessionId }: { sessionId: string }) {
  const frames = useSessionStore(
    (state) => state.rawFramesBySession[sessionId] ?? EMPTY_RAW_FRAMES,
  );
  const protocolStats = useSessionStore(
    (state) => state.mavlinkProtocolStatsBySession[sessionId],
  );
  const selectedPeerId = useSessionStore(
    (state) => state.selectedPeerBySession[sessionId] ?? null,
  );
  const parserId = useSessionStore(
    (state) => state.sessionsById[sessionId]?.parser.id,
  );
  const [now, setNow] = useState(0);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  const health = useMemo(() => {
    const windowStart = now - 5000;
    const rxFrames = frames.filter((frame) => (
      frame.direction === 'rx' && (!selectedPeerId || frame.peerId === selectedPeerId)
    ));
    const recentFrames = rxFrames.filter((frame) => frame.timestampMs >= windowStart);
    const latestRxMs = rxFrames.reduce(
      (latest, frame) => Math.max(latest, frame.timestampMs),
      0,
    );
    const bytesPerSecond = recentFrames.reduce((sum, frame) => sum + frame.sizeBytes, 0) / 5;
    const packetsPerSecond = recentFrames.length / 5;

    const sources = Object.values(protocolStats?.sources ?? {}).filter((source) => (
      !selectedPeerId || source.peerId === selectedPeerId
    ));
    const packets = sources.reduce((sum, source) => sum + source.packetCount, 0);
    const missing = sources.reduce((sum, source) => sum + source.missingPackets, 0);
    const lossPercent = packets + missing > 0 ? (missing / (packets + missing)) * 100 : 0;
    return { latestRxMs, bytesPerSecond, packetsPerSecond, lossPercent };
  }, [frames, now, protocolStats, selectedPeerId]);

  const ageSeconds = health.latestRxMs > 0 ? Math.max(0, (now - health.latestRxMs) / 1000) : null;
  const tone = ageSeconds == null || ageSeconds > 5 || health.lossPercent >= 15
    ? 'border-red-900/70 bg-red-950/20 text-red-300'
    : ageSeconds > 2 || health.lossPercent >= 5
      ? 'border-amber-900/70 bg-amber-950/20 text-amber-300'
      : 'border-emerald-900/70 bg-emerald-950/20 text-emerald-300';
  const label = ageSeconds == null
    ? 'Waiting for RX'
    : ageSeconds > 2
      ? `No RX ${Math.round(ageSeconds)}s`
      : `RX ${health.packetsPerSecond.toFixed(1)}/s`;
  const lossLabel = parserId === 'mavlink' ? ` · ${health.lossPercent.toFixed(1)}% loss` : '';

  return (
    <span
      className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded border px-2 text-[10px] tabular-nums max-[760px]:hidden ${tone}`}
      title={`${label}; ${Math.round(health.bytesPerSecond)} bytes/s${lossLabel}`}
    >
      <Activity size={12} />
      {label}{lossLabel}
    </span>
  );
}

function PeerSelector({ sessionId, transport }: { sessionId: string; transport: TransportConfig }) {
  const peers = useSessionStore((s) => s.peersBySession[sessionId] ?? EMPTY_SESSION_PEERS);
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const setSelectedPeer = useSessionStore((s) => s.setSelectedPeer);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const sortedPeers = useMemo(() => sortPeers(peers), [peers]);
  const selectedPeer = selectedPeerId
    ? sortedPeers.find((peer) => peer.peerId === selectedPeerId) ?? null
    : null;
  const connectedCount = sortedPeers.filter((peer) => peer.connected).length;
  const totalCount = sortedPeers.length;
  const peerNoun = transport.kind === 'tcp-server' ? 'clients' : 'peers';
  const allLabel = transport.kind === 'tcp-server' ? 'All clients' : 'All peers';
  const buttonLabel = selectedPeer ? selectedPeer.peerId : allLabel;
  const buttonTitle = selectedPeer
    ? `${selectedPeer.peerId} ${selectedPeer.peerAddr}`
    : `Show all ${peerNoun}`;

  useEffect(() => {
    if (!open) return undefined;

    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [open]);

  const choosePeer = (peerId: string | null) => {
    setSelectedPeer(sessionId, peerId);
    setOpen(false);
  };

  return (
    <div className="relative flex items-center gap-2 max-[1000px]:gap-1" ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        title={buttonTitle}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex h-7 max-w-56 items-center gap-1.5 rounded border border-slate-700 bg-slate-950 px-2 text-[10px] text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100 max-[1000px]:max-w-36"
      >
        <Users size={12} className="shrink-0 text-slate-500" />
        <span className="truncate">{buttonLabel}</span>
        <ChevronDown size={12} className="shrink-0 text-slate-500" />
      </button>

      <span
        className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-[10px] tabular-nums max-[950px]:hidden ${
          connectedCount > 0
            ? 'border-emerald-800/70 text-emerald-300'
            : 'border-slate-800 text-slate-500'
        }`}
        title={`${connectedCount} connected / ${totalCount} known ${peerNoun}`}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            connectedCount > 0 ? 'bg-emerald-400' : 'bg-slate-600'
          }`}
        />
        {connectedCount}/{totalCount}
      </span>

      {open && (
        <div
          role="listbox"
          className="absolute right-0 top-8 z-50 w-72 overflow-hidden rounded border border-slate-700 bg-slate-950 shadow-xl shadow-black/40"
        >
          <button
            type="button"
            role="option"
            aria-selected={selectedPeerId === null}
            onClick={() => choosePeer(null)}
            className={`flex w-full items-center justify-between px-2.5 py-2 text-left text-[11px] transition-colors ${
              selectedPeerId === null
                ? 'bg-slate-800 text-slate-100'
                : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
            }`}
          >
            <span>{allLabel}</span>
            <span className="text-[10px] text-slate-500">{totalCount} known</span>
          </button>

          <div className="max-h-64 overflow-y-auto border-t border-slate-800">
            {sortedPeers.length === 0 ? (
              <div className="px-2.5 py-3 text-[11px] text-slate-600">
                No {peerNoun} observed yet.
              </div>
            ) : (
              sortedPeers.map((peer) => {
                const selected = peer.peerId === selectedPeerId;
                return (
                  <button
                    key={peer.peerId}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => choosePeer(peer.peerId)}
                    className={`flex w-full items-start gap-2 px-2.5 py-2 text-left transition-colors ${
                      selected
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                    }`}
                  >
                    <span
                      className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                        peer.connected ? 'bg-emerald-400' : 'bg-slate-600'
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-mono text-[11px]">{peer.peerId}</span>
                        <span className="shrink-0 text-[10px] text-slate-600">
                          {peer.connected ? 'connected' : 'offline'}
                        </span>
                      </span>
                      <span className="block truncate text-[10px] text-slate-500">
                        {peer.peerAddr}
                      </span>
                    </span>
                    <span className="shrink-0 text-[10px] text-slate-600">
                      RX {formatPeerTime(peer.lastRxMs)}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default function SessionToolbar({ sessionId, onEdit }: Props) {
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const statusMessage = useSessionStore((s) => s.sessionStatusMessageById[sessionId] ?? null);
  const config = useSessionStore((s) => s.sessionsById[sessionId]);
  const hasArchivePeers = useSessionStore((s) => (s.peersBySession[sessionId]?.length ?? 0) > 0);
  const setSessionWorkspaceError = useSessionStore((s) => s.setSessionWorkspaceError);
  const setSessionStatusLocally = useSessionStore((s) => s.setSessionStatusLocally);
  const repeatSend = useSessionStore(
    (s) => s.repeatSendBySession[sessionId] ?? null,
  );
  const [savingArchive, setSavingArchive] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement | null>(null);

  const isArchive = config ? isSessionArchiveConfig(config) : false;
  const isFile = config?.transport.kind === 'file';
  const isConnected = status === 'connected' || status === 'ready';
  const isConnecting = status === 'connecting' || status === 'loading';
  const isDisconnecting = status === 'disconnecting';
  const isBusy = isConnected || isConnecting || status === 'disconnecting';

  useEffect(() => {
    if (!actionsOpen) return undefined;
    const handlePointerDown = (event: PointerEvent) => {
      if (!actionsRef.current?.contains(event.target as Node)) setActionsOpen(false);
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [actionsOpen]);

  const handleConnect = async () => {
    setSessionWorkspaceError(sessionId, null);
    setSessionStatusLocally(sessionId, config?.transport.kind === 'file' ? 'loading' : 'connecting');
    try {
      await connectSession(sessionId);
      showToast({
        tone: 'success',
        title: config?.transport.kind === 'file' ? 'Document opened' : 'Connection established',
        message: config?.name,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('Connect failed:', e);
      setSessionStatusLocally(sessionId, 'error');
      setSessionWorkspaceError(sessionId, `Connect failed: ${msg}`);
      showToast({ tone: 'error', title: 'Connection failed', message: msg });
    }
  };

  const handleDisconnect = async () => {
    if (
      repeatSend
      && !await requestConfirmation({
        title: isFile ? 'Close document?' : 'Disconnect session?',
        message: 'A repeat transmission is still running. Disconnecting will stop it.',
        confirmLabel: isFile ? 'Close Document' : 'Disconnect',
        tone: 'danger',
      })
    ) {
      return;
    }
    setSessionWorkspaceError(sessionId, null);
    setSessionStatusLocally(sessionId, 'disconnecting');
    try {
      await disconnectSession(sessionId);
      showToast({
        tone: 'success',
        title: isFile ? 'Document closed' : 'Session disconnected',
        message: config?.name,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('Disconnect failed:', e);
      setSessionStatusLocally(sessionId, 'error');
      setSessionWorkspaceError(sessionId, `Disconnect failed: ${msg}`);
      showToast({ tone: 'error', title: 'Disconnect failed', message: msg });
    }
  };

  const handleSaveArchive = async () => {
    if (savingArchive) return;
    setSessionWorkspaceError(sessionId, null);
    setSavingArchive(true);
    try {
      const result = await saveSessionArchiveForSession(sessionId);
      if (result) {
        appendAppLog({
          level: 'info',
          scope: `session:${sessionId}`,
          message: `Saved session archive: ${result.path}`,
        });
        showToast({
          tone: 'success',
          title: 'Session archive saved',
          message: result.path,
        });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('Save session archive failed:', e);
      setSessionWorkspaceError(sessionId, `Save session archive failed: ${msg}`);
      showToast({ tone: 'error', title: 'Could not save archive', message: msg });
    } finally {
      setSavingArchive(false);
    }
  };

  if (!config) return null;

  const completenessLabel =
    status === 'ready' && statusMessage
      ? statusMessage === 'complete'
        ? 'COMPLETE'
        : 'PARTIAL'
      : null;
  const ResourceIcon = isFile ? FileText : Radio;
  const statusTone = isConnected
    ? 'bg-emerald-400'
    : isConnecting || status === 'disconnecting'
      ? 'bg-amber-400'
      : status === 'error'
        ? 'bg-red-500'
        : 'bg-slate-600';
  const statusLabel = status === 'idle'
    ? isFile ? 'Closed' : 'Disconnected'
    : status.charAt(0).toUpperCase() + status.slice(1);

  return (
    <div className="flex h-14 shrink-0 items-center gap-4 border-b border-slate-800 bg-slate-900 px-4 max-[1000px]:gap-2 max-[1000px]:px-3">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-950 text-slate-400 max-[850px]:hidden">
          <ResourceIcon size={15} />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-slate-100">{config.name}</span>
          <span className="mt-0.5 block text-[11px] text-slate-500">
            {config.transport.kind.replace('-', ' ')} · {config.parser.id.toUpperCase()}
          </span>
        </span>

        <span className="ml-1 inline-flex shrink-0 items-center gap-1.5 text-xs text-slate-400" title={statusLabel}>
          <span className={`h-2 w-2 rounded-full ${statusTone}`} />
          <span className="max-[900px]:hidden">{statusLabel}</span>
        </span>

        {repeatSend && (
          <span
            className="inline-flex h-5 shrink-0 items-center gap-1.5 rounded-md border border-amber-800/70 bg-amber-950/50 px-2 text-[10px] font-medium leading-none text-amber-300"
            title={`Repeat transmission is running: ${formatRepeatSendProgress(repeatSend)}`}
          >
            <SendHorizontal size={11} />
            <span>Sending {formatRepeatSendProgress(repeatSend)}</span>
          </span>
        )}

        {isArchive && (
          <span className="rounded-md bg-cyan-950/60 px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-cyan-300 max-[1050px]:hidden">
            Archive
          </span>
        )}

        {isFile && !isArchive && (
          <span className="rounded-md bg-amber-950/50 px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-amber-400 max-[1050px]:hidden">
            Read-only
          </span>
        )}

        {isFile && !isArchive && completenessLabel && (
          <span
            className={`rounded-md px-2 py-1 text-[10px] font-medium uppercase tracking-wide max-[1120px]:hidden ${
              completenessLabel === 'COMPLETE'
                ? 'bg-emerald-950/50 text-emerald-400'
                : 'bg-amber-950/50 text-amber-400'
            }`}
          >
            {completenessLabel}
          </span>
        )}
      </div>

      {!isFile && isConnected && <ConnectionHealth sessionId={sessionId} />}

      {(transportUsesPeers(config.transport) || (isArchive && hasArchivePeers)) && (
        <PeerSelector sessionId={sessionId} transport={config.transport} />
      )}

      <div className="relative" ref={actionsRef}>
        <button
          type="button"
          onClick={() => setActionsOpen((open) => !open)}
          aria-haspopup="menu"
          aria-expanded={actionsOpen}
          title="Session actions"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200"
        >
          <MoreHorizontal size={17} />
        </button>

        {actionsOpen && (
          <div
            role="menu"
            className="absolute right-0 top-9 z-50 w-48 overflow-hidden rounded-lg border border-slate-700 bg-slate-950 py-1 shadow-xl shadow-black/40"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setActionsOpen(false);
                void handleSaveArchive();
              }}
              disabled={savingArchive}
              className="flex h-9 w-full items-center gap-2.5 px-3 text-left text-xs text-slate-400 transition-colors hover:bg-slate-900 hover:text-cyan-300 disabled:text-slate-700"
            >
              <Save size={14} />
              {savingArchive ? 'Saving archive…' : 'Save session archive'}
            </button>
            {onEdit && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setActionsOpen(false);
                  onEdit();
                }}
                disabled={isBusy || isArchive}
                title={
                  isArchive
                    ? 'Archive sessions are read-only'
                    : isBusy
                      ? 'Disconnect before editing'
                      : 'Edit connection'
                }
                className="flex h-9 w-full items-center gap-2.5 px-3 text-left text-xs text-slate-400 transition-colors hover:bg-slate-900 hover:text-emerald-300 disabled:text-slate-700"
              >
                <Pencil size={14} />
                Edit connection
              </button>
            )}
          </div>
        )}
      </div>

      {!isArchive && (isFile ? (
        isConnected ? (
          <button
            type="button"
            onClick={handleDisconnect}
            className="h-8 rounded-lg bg-red-900/70 px-3 text-xs font-medium text-red-200 transition-colors hover:bg-red-800"
          >
            Close
          </button>
        ) : isDisconnecting ? (
          <button
            type="button"
            disabled
            className="h-8 rounded-lg bg-slate-700 px-3 text-xs font-medium text-slate-500"
          >
            Closing...
          </button>
        ) : (
          <button
            type="button"
            onClick={handleConnect}
            disabled={isConnecting}
            className="h-8 rounded-lg bg-emerald-800 px-3 text-xs font-medium text-emerald-100 transition-colors hover:bg-emerald-700 disabled:bg-slate-700 disabled:text-slate-500"
          >
            {isConnecting ? 'Opening...' : status === 'error' ? 'Retry' : 'Open'}
          </button>
        )
      ) : isConnected ? (
        <button
          type="button"
          onClick={handleDisconnect}
          className="h-8 rounded-lg bg-red-900/70 px-3 text-xs font-medium text-red-200 transition-colors hover:bg-red-800"
        >
          Disconnect
        </button>
      ) : isDisconnecting ? (
        <button
          type="button"
          disabled
          className="h-8 rounded-lg bg-slate-700 px-3 text-xs font-medium text-slate-500"
        >
          Disconnecting...
        </button>
      ) : (
        <button
          type="button"
          onClick={handleConnect}
          disabled={isConnecting}
          className="h-8 rounded-lg bg-emerald-800 px-3 text-xs font-medium text-emerald-100 transition-colors hover:bg-emerald-700 disabled:bg-slate-700 disabled:text-slate-500"
        >
          {isConnecting ? 'Connecting...' : status === 'error' ? 'Retry' : 'Connect'}
        </button>
      ))}
    </div>
  );
}
