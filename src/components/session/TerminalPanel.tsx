import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { Trash2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { sendSessionBytes } from '../../services/SessionBridge';
import { EMPTY_RAW_FRAMES } from '../../store/session/defaults';
import { filterRawFramesByPeer } from '../../store/session/peerFilters';
import { useSessionStore } from '../../store/useSessionStore';
import { decodeTerminalFrameBytes } from './terminalBytes';

interface Props {
  sessionId: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function TerminalPanel({ sessionId }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const lastFrameIdRef = useRef(0);
  const sendQueueRef = useRef<Promise<void>>(Promise.resolve());
  const connectedRef = useRef(false);

  const frames = useSessionStore(
    (state) => state.rawFramesBySession[sessionId] ?? EMPTY_RAW_FRAMES,
  );
  const selectedPeerId = useSessionStore(
    (state) => state.selectedPeerBySession[sessionId] ?? null,
  );
  const status = useSessionStore(
    (state) => state.sessionStatusById[sessionId] ?? 'idle',
  );
  const startedAtMs = useSessionStore(
    (state) => state.sessionStartedAtMsById[sessionId] ?? 0,
  );
  const setSessionWorkspaceError = useSessionStore(
    (state) => state.setSessionWorkspaceError,
  );
  const isConnected = status === 'connected' || status === 'ready';

  useEffect(() => {
    connectedRef.current = isConnected;
    if (terminalRef.current) {
      terminalRef.current.options.disableStdin = !isConnected;
    }
  }, [isConnected]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const terminal = new Terminal({
      allowProposedApi: false,
      convertEol: false,
      cursorBlink: true,
      cursorStyle: 'block',
      disableStdin: !connectedRef.current,
      drawBoldTextInBrightColors: true,
      fontFamily: 'Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.15,
      scrollback: 10_000,
      theme: {
        background: '#020617',
        foreground: '#cbd5e1',
        cursor: '#34d399',
        cursorAccent: '#020617',
        selectionBackground: '#164e63aa',
        black: '#0f172a',
        red: '#fb7185',
        green: '#34d399',
        yellow: '#fbbf24',
        blue: '#38bdf8',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#e2e8f0',
        brightBlack: '#64748b',
        brightRed: '#fda4af',
        brightGreen: '#6ee7b7',
        brightYellow: '#fde68a',
        brightBlue: '#7dd3fc',
        brightMagenta: '#d8b4fe',
        brightCyan: '#67e8f9',
        brightWhite: '#f8fafc',
      },
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.open(container);
    terminalRef.current = terminal;

    const fit = () => {
      try {
        fitAddon.fit();
      } catch {
        // The panel can be briefly size-less while sessions are switching.
      }
    };
    const animationFrame = window.requestAnimationFrame(() => {
      fit();
      terminal.focus();
    });
    const resizeObserver = new ResizeObserver(fit);
    resizeObserver.observe(container);

    const inputDisposable = terminal.onData((data) => {
      if (!connectedRef.current || data.length === 0) return;
      const bytes = Array.from(new TextEncoder().encode(data));
      sendQueueRef.current = sendQueueRef.current
        .then(() => (
          connectedRef.current
            ? sendSessionBytes(sessionId, bytes)
            : Promise.resolve()
        ))
        .catch((error: unknown) => {
          setSessionWorkspaceError(
            sessionId,
            `Terminal send failed: ${errorMessage(error)}`,
          );
        });
    });

    return () => {
      connectedRef.current = false;
      window.cancelAnimationFrame(animationFrame);
      resizeObserver.disconnect();
      inputDisposable.dispose();
      fitAddon.dispose();
      terminal.dispose();
      terminalRef.current = null;
    };
  }, [sessionId, setSessionWorkspaceError]);

  useEffect(() => {
    lastFrameIdRef.current = 0;
    terminalRef.current?.reset();
  }, [selectedPeerId, sessionId, startedAtMs]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;

    const visibleFrames = filterRawFramesByPeer(frames, selectedPeerId);
    for (const frame of visibleFrames) {
      const frameId = Number.parseInt(frame.frameId, 10);
      if (
        frame.direction !== 'rx'
        || !Number.isFinite(frameId)
        || frameId <= lastFrameIdRef.current
      ) {
        continue;
      }

      terminal.write(decodeTerminalFrameBytes(frame));
      lastFrameIdRef.current = frameId;
    }
  }, [frames, selectedPeerId, startedAtMs]);

  return (
    <div className="relative h-full min-h-0 bg-slate-950">
      <div
        ref={containerRef}
        className="h-full w-full px-3 py-2"
        aria-label="Terminal"
      />
      <button
        type="button"
        onClick={() => {
          terminalRef.current?.clear();
          terminalRef.current?.focus();
        }}
        aria-label="Clear terminal"
        title="Clear terminal"
        className="absolute right-4 top-3 z-10 flex h-7 w-7 items-center justify-center rounded border border-slate-700/80 bg-slate-900/90 text-slate-500 shadow transition-colors hover:border-slate-600 hover:text-slate-200"
      >
        <Trash2 size={13} />
      </button>
    </div>
  );
}
