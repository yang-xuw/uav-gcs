import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, RefreshCw } from 'lucide-react';
import { useSessionStore } from '../../store/useSessionStore';
import { requestConfirmation } from '../../store/useConfirmDialogStore';
import { showToast } from '../../store/useToastStore';
import Button from '../ui/Button';
import AnchoredPopover from '../ui/AnchoredPopover';
import Modal from '../ui/Modal';
import {
  connectSession,
  createSession,
  listSerialPorts,
  updateSession,
  type ParserConfig,
  type SessionConfig,
  type SerialPortInfo,
  type TransportConfig,
} from '../../services/SessionBridge';
import { validateNetworkPort } from '../../services/connectionValidation';

type LiveTransportKind = Exclude<TransportConfig['kind'], 'file'>;

const TRANSPORT_KINDS: Array<{ id: LiveTransportKind; label: string }> = [
  { id: 'serial', label: 'Serial' },
  { id: 'tcp-client', label: 'TCP Client' },
  { id: 'tcp-server', label: 'TCP Server' },
  { id: 'udp', label: 'UDP' },
];

const SERIAL_BAUD_OPTIONS = [
  '9600',
  '38400',
  '57600',
  '115200',
  '230400',
  '460800',
  '500000',
  '921600',
  '1000000',
  '2000000',
];

const INPUT_CLASS = 'h-9 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-200 outline-none transition-colors placeholder:text-slate-700 hover:border-slate-600 focus:border-emerald-500';
const LABEL_CLASS = 'mb-1.5 block text-xs font-medium text-slate-400';

function describeSerialPort(port: SerialPortInfo): string {
  return port.port_type;
}

function buildDefaultSessionName(sessions: SessionConfig[]): string {
  let maxIndex = 0;

  for (const session of sessions) {
    const match = /^session(\d+)$/i.exec(session.name.trim());
    if (!match) continue;
    const index = parseInt(match[1], 10);
    if (Number.isFinite(index)) {
      maxIndex = Math.max(maxIndex, index);
    }
  }

  return `session${maxIndex + 1}`;
}

function buildParserConfig(id: string): ParserConfig {
  switch (id) {
    case 'raw':
      return { id: 'raw' };
    case 'mavlink':
      return { id: 'mavlink' };
    case 'hlog':
      return { id: 'hlog' };
    case 'ulg':
      return { id: 'ulg' };
    default:
      return { id };
  }
}

interface Props {
  open: boolean;
  onClose: () => void;
  editSessionId?: string;
}

export default function SessionCreateDialog({ open, onClose, editSessionId }: Props) {
  const parserDescriptors = useSessionStore((s) => s.parserDescriptors);
  const sessionsById = useSessionStore((s) => s.sessionsById);
  const sessionOrder = useSessionStore((s) => s.sessionOrder);
  const addSession = useSessionStore((s) => s.addSession);
  const replaceSession = useSessionStore((s) => s.replaceSession);
  const setActiveSession = useSessionStore((s) => s.setActiveSession);
  const setSessionStatusLocally = useSessionStore((s) => s.setSessionStatusLocally);
  const setSessionWorkspaceError = useSessionStore((s) => s.setSessionWorkspaceError);

  const orderedSessions = sessionOrder
    .map((id) => sessionsById[id])
    .filter(Boolean) as SessionConfig[];
  const defaultSessionName = buildDefaultSessionName(orderedSessions);
  const editConfig = editSessionId ? sessionsById[editSessionId] : undefined;
  const initialTransport = editConfig?.transport.kind === 'file'
    ? undefined
    : editConfig?.transport;

  const [name, setName] = useState(editConfig?.name ?? defaultSessionName);
  const [transportKind, setTransportKind] = useState<LiveTransportKind>(
    initialTransport?.kind ?? 'serial',
  );
  const [serialPort, setSerialPort] = useState(
    initialTransport?.kind === 'serial' ? initialTransport.port : '',
  );
  const [serialBaud, setSerialBaud] = useState(
    initialTransport?.kind === 'serial' ? String(initialTransport.baudRate) : '115200',
  );
  const [serialPorts, setSerialPorts] = useState<SerialPortInfo[]>([]);
  const [serialPortsLoading, setSerialPortsLoading] = useState(false);
  const [serialPortMenuOpen, setSerialPortMenuOpen] = useState(false);
  const [tcpHost, setTcpHost] = useState(
    initialTransport?.kind === 'tcp-client' ? initialTransport.host : '127.0.0.1',
  );
  const [tcpPort, setTcpPort] = useState(
    initialTransport?.kind === 'tcp-client' ? String(initialTransport.port) : '8080',
  );
  const [tcpServerHost, setTcpServerHost] = useState(
    initialTransport?.kind === 'tcp-server' ? initialTransport.host : '0.0.0.0',
  );
  const [tcpServerPort, setTcpServerPort] = useState(
    initialTransport?.kind === 'tcp-server' ? String(initialTransport.port) : '8080',
  );
  const [udpLocalHost, setUdpLocalHost] = useState(
    initialTransport?.kind === 'udp' ? initialTransport.localHost : '0.0.0.0',
  );
  const [udpLocalPort, setUdpLocalPort] = useState(
    initialTransport?.kind === 'udp' ? String(initialTransport.localPort) : '14550',
  );
  const [udpRemoteHost, setUdpRemoteHost] = useState(
    initialTransport?.kind === 'udp' ? initialTransport.remoteHost ?? '' : '',
  );
  const [udpRemotePort, setUdpRemotePort] = useState(
    initialTransport?.kind === 'udp' && initialTransport.remotePort != null
      ? String(initialTransport.remotePort)
      : '',
  );
  const [parserId, setParserId] = useState(editConfig?.parser.id ?? 'mavlink');
  const [error, setError] = useState<string | null>(
    editConfig?.transport.kind === 'file'
      ? 'File sessions are opened from the sidebar and cannot be edited.'
      : null,
  );
  const [saving, setSaving] = useState(false);
  const [baudMenuOpen, setBaudMenuOpen] = useState(false);

  const isEdit = !!editSessionId;
  const selectableParsers = parserDescriptors.filter((p) => p.id !== 'hlog' && p.id !== 'ulg');
  const serialMenuRef = useRef<HTMLDivElement | null>(null);
  const baudMenuRef = useRef<HTMLDivElement | null>(null);
  const serialPopoverRef = useRef<HTMLDivElement | null>(null);
  const baudPopoverRef = useRef<HTMLDivElement | null>(null);

  const refreshSerialPorts = useCallback(async () => {
    setSerialPortsLoading(true);
    try {
      const ports = await listSerialPorts();
      setSerialPorts(ports);
      setSerialPort((current) => {
        const trimmed = current.trim();
        if (trimmed) {
          return trimmed;
        }
        return ports[0]?.name ?? '';
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSerialPortsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || transportKind !== 'serial') {
      return;
    }

    const timer = window.setTimeout(() => void refreshSerialPorts(), 0);
    return () => window.clearTimeout(timer);
  }, [open, transportKind, refreshSerialPorts]);

  useEffect(() => {
    if (!serialPortMenuOpen && !baudMenuOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;

      if (
        serialPortMenuOpen
        && !serialMenuRef.current?.contains(target)
        && !serialPopoverRef.current?.contains(target)
      ) {
        setSerialPortMenuOpen(false);
      }

      if (
        baudMenuOpen
        && !baudMenuRef.current?.contains(target)
        && !baudPopoverRef.current?.contains(target)
      ) {
        setBaudMenuOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [serialPortMenuOpen, baudMenuOpen]);

  if (!open) return null;

  const buildTransport = (): TransportConfig | null => {
    switch (transportKind) {
      case 'serial':
        return {
          kind: 'serial',
          port: serialPort.trim(),
          baudRate: Number(serialBaud.trim()),
        };
      case 'tcp-client':
        return {
          kind: 'tcp-client',
          host: tcpHost.trim(),
          port: Number(tcpPort.trim()),
        };
      case 'tcp-server':
        return {
          kind: 'tcp-server',
          host: tcpServerHost.trim(),
          port: Number(tcpServerPort.trim()),
        };
      case 'udp': {
        const remoteHost = udpRemoteHost.trim();
        const remotePortText = udpRemotePort.trim();
        const remotePort = Number(remotePortText);
        return {
          kind: 'udp',
          localHost: udpLocalHost.trim(),
          localPort: Number(udpLocalPort.trim()),
          ...(remoteHost && remotePortText && Number.isInteger(remotePort)
            ? { remoteHost, remotePort }
            : {}),
        };
      }
      default:
        return null;
    }
  };

  const handleSubmit = async () => {
    if (!name.trim()) return;

    const sessionState = useSessionStore.getState();
    const currentSessionId = sessionState.activeSessionId;
    if (
      !isEdit
      && currentSessionId
      && sessionState.repeatSendActiveBySession[currentSessionId]
      && !await requestConfirmation({
        title: 'Create another connection?',
        message: 'A repeat send is running in Console. Creating this connection will stop the repeated transmission.',
        confirmLabel: 'Create Connection',
        tone: 'warning',
      })
    ) {
      return;
    }

    const transport = buildTransport();
    if (!transport) return;

    if (transport.kind === 'tcp-client') {
      if (!transport.host) {
        setError('TCP remote host is required.');
        return;
      }
      const portError = validateNetworkPort(tcpPort, 'TCP remote port');
      if (portError) {
        setError(portError);
        return;
      }
    }

    if (transport.kind === 'tcp-server') {
      if (!transport.host) {
        setError('TCP bind host is required.');
        return;
      }
      const portError = validateNetworkPort(tcpServerPort, 'TCP bind port');
      if (portError) {
        setError(portError);
        return;
      }
    }

    if (transport.kind === 'serial' && !transport.port) {
      setError('Serial port is required.');
      return;
    }

    if (
      transport.kind === 'serial'
      && (!Number.isInteger(transport.baudRate) || transport.baudRate <= 0)
    ) {
      setError('Baud rate must be a positive integer.');
      return;
    }

    if (transport.kind === 'udp') {
      if (!transport.localHost) {
        setError('UDP local host is required.');
        return;
      }
      const localPortError = validateNetworkPort(udpLocalPort, 'UDP local port');
      if (localPortError) {
        setError(localPortError);
        return;
      }
      const remoteHost = udpRemoteHost.trim();
      const remotePortText = udpRemotePort.trim();
      const remotePort = Number(remotePortText);

      if (!remoteHost && remotePortText) {
        setError('UDP remote host is required when remote port is set.');
        return;
      }

      if (remoteHost && !remotePortText) {
        setError('UDP remote port is required when remote host is set.');
        return;
      }

      if (
        remoteHost
        && (!Number.isInteger(remotePort) || remotePort <= 0 || remotePort > 65535)
      ) {
        setError('UDP remote port must be an integer from 1 to 65535.');
        return;
      }
    }

    const parser = buildParserConfig(parserId);

    const config: SessionConfig = {
      id: editSessionId ?? crypto.randomUUID(),
      name: name.trim(),
      transport,
      parser,
    };

    setSaving(true);
    setError(null);

    try {
      if (isEdit) {
        await updateSession(config);
        replaceSession(config);
      } else {
        await createSession(config);
        addSession(config);
        setActiveSession(config.id);
        setSessionStatusLocally(config.id, 'connecting');
        try {
          await connectSession(config.id);
        } catch (caught) {
          const message = caught instanceof Error ? caught.message : String(caught);
          setSessionStatusLocally(config.id, 'error');
          setSessionWorkspaceError(config.id, message);
          showToast({
            tone: 'error',
            title: 'Connection saved but could not start',
            message: `${message} Use Retry after correcting the endpoint.`,
            durationMs: 8000,
          });
          onClose();
          return;
        }
      }

      setActiveSession(config.id);
      showToast({
        tone: 'success',
        title: isEdit ? 'Connection updated' : 'Connection created',
        message: config.name,
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!saving) onClose();
      }}
      title={isEdit ? 'Edit Connection' : 'New Connection'}
      description={isEdit
        ? 'Update the transport or parser used by this connection.'
        : 'Configure a live serial, TCP, or UDP connection.'}
      widthClassName="w-[680px]"
    >
      <div className="space-y-5 p-6">
        {error && (
          <div className="flex items-start gap-2.5 rounded-lg border border-red-800 bg-red-950/30 px-3 py-2.5 text-xs leading-5 text-red-300">
            <AlertCircle size={15} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div>
          <label className={LABEL_CLASS}>Connection name</label>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Vehicle link"
            className={INPUT_CLASS}
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Enter') void handleSubmit();
            }}
          />
        </div>

        <section>
          <label className={LABEL_CLASS}>Transport</label>
          <div className="grid grid-cols-4 gap-2 max-[640px]:grid-cols-2">
            {TRANSPORT_KINDS.map((transport) => (
              <button
                key={transport.id}
                type="button"
                onClick={() => setTransportKind(transport.id)}
                className={`h-9 rounded-lg border px-3 text-xs font-medium transition-colors ${
                  transportKind === transport.id
                    ? 'border-emerald-600 bg-emerald-950/40 text-emerald-300'
                    : 'border-slate-700 bg-slate-950 text-slate-500 hover:border-slate-600 hover:text-slate-300'
                }`}
              >
                {transport.label}
              </button>
            ))}
          </div>
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-950/40 p-4">
          {transportKind === 'serial' && (
            <div className="grid grid-cols-2 gap-4 max-[640px]:grid-cols-1">
              <div className="min-w-0">
                <label className={LABEL_CLASS}>Serial port</label>
                <div ref={serialMenuRef} className="relative">
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (serialPortsLoading) return;
                        setSerialPortMenuOpen((menuOpen) => !menuOpen);
                        setBaudMenuOpen(false);
                      }}
                      disabled={serialPortsLoading}
                      className="flex h-9 min-w-0 flex-1 items-center rounded-lg border border-slate-700 bg-slate-950 px-3 text-left text-sm text-slate-200 transition-colors hover:border-slate-600 focus:border-emerald-500 focus:outline-none disabled:text-slate-600"
                    >
                      <span className="truncate">
                        {serialPortsLoading ? 'Scanning serial ports…' : serialPort || 'Select a serial port'}
                      </span>
                      <ChevronDown size={14} className="ml-auto shrink-0 text-slate-600" />
                    </button>
                    <Button
                      size="sm"
                      onClick={() => void refreshSerialPorts()}
                      disabled={serialPortsLoading || saving}
                      icon={<RefreshCw size={13} className={serialPortsLoading ? 'animate-spin' : ''} />}
                    >
                      Refresh
                    </Button>
                  </div>

                  <AnchoredPopover
                    ref={serialPopoverRef}
                    open={serialPortMenuOpen && !serialPortsLoading}
                    anchorRef={serialMenuRef}
                    width={512}
                    maxHeight={288}
                    className="rounded-lg border border-slate-700 bg-slate-900 shadow-2xl shadow-black/40"
                  >
                    {serialPort && !serialPorts.some((port) => port.name === serialPort) && (
                      <button
                        type="button"
                        onClick={() => setSerialPortMenuOpen(false)}
                        className="flex w-full items-center gap-3 border-b border-slate-800 bg-slate-800/70 px-3 py-2.5 text-left"
                      >
                        <span className="shrink-0 font-mono text-sm text-slate-200">{serialPort}</span>
                        <span className="truncate text-[11px] text-amber-400">Saved port not currently detected</span>
                      </button>
                    )}
                    {serialPorts.length === 0 ? (
                      <div className="px-3 py-3 text-xs text-slate-500">No serial ports detected.</div>
                    ) : serialPorts.map((port) => (
                      <button
                        key={port.name}
                        type="button"
                        onClick={() => {
                          setSerialPort(port.name);
                          setSerialPortMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-3 border-b border-slate-800 px-3 py-2.5 text-left transition-colors last:border-b-0 hover:bg-slate-800 ${
                          serialPort === port.name ? 'bg-emerald-950/30' : ''
                        }`}
                      >
                        <span className="shrink-0 font-mono text-sm text-slate-200">{port.name}</span>
                        <span className="truncate text-[11px] text-slate-500">{describeSerialPort(port)}</span>
                      </button>
                    ))}
                  </AnchoredPopover>
                </div>
              </div>

              <div className="min-w-0">
                <label className={LABEL_CLASS}>Baud rate</label>
                <div ref={baudMenuRef} className="relative">
                  <input
                    type="text"
                    value={serialBaud}
                    onChange={(event) => setSerialBaud(event.target.value)}
                    placeholder="115200"
                    className={`${INPUT_CLASS} pr-10 font-mono`}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setBaudMenuOpen((menuOpen) => !menuOpen);
                      setSerialPortMenuOpen(false);
                    }}
                    className="absolute inset-y-px right-px flex w-9 items-center justify-center rounded-r-lg text-slate-600 transition-colors hover:bg-slate-800 hover:text-slate-300"
                    aria-label="Select baud rate"
                  >
                    <ChevronDown size={14} />
                  </button>
                  <AnchoredPopover
                    ref={baudPopoverRef}
                    open={baudMenuOpen}
                    anchorRef={baudMenuRef}
                    maxHeight={256}
                    className="rounded-lg border border-slate-700 bg-slate-900 shadow-2xl shadow-black/40"
                  >
                    {SERIAL_BAUD_OPTIONS.map((baud) => (
                      <button
                        key={baud}
                        type="button"
                        onClick={() => {
                          setSerialBaud(baud);
                          setBaudMenuOpen(false);
                        }}
                        className={`w-full border-b border-slate-800 px-3 py-2 text-left font-mono text-xs transition-colors last:border-b-0 hover:bg-slate-800 ${
                          serialBaud === baud ? 'bg-emerald-950/30 text-emerald-300' : 'text-slate-300'
                        }`}
                      >
                        {baud}
                      </button>
                    ))}
                  </AnchoredPopover>
                </div>
              </div>
            </div>
          )}

          {transportKind === 'tcp-client' && (
            <div className="grid grid-cols-[minmax(0,1fr)_140px] gap-4 max-[640px]:grid-cols-1">
              <div>
                <label className={LABEL_CLASS}>Remote host</label>
                <input type="text" value={tcpHost} onChange={(event) => setTcpHost(event.target.value)} placeholder="127.0.0.1" className={INPUT_CLASS} />
              </div>
              <div>
                <label className={LABEL_CLASS}>Remote port</label>
                <input type="text" value={tcpPort} onChange={(event) => setTcpPort(event.target.value)} placeholder="8080" className={`${INPUT_CLASS} font-mono`} />
              </div>
            </div>
          )}

          {transportKind === 'tcp-server' && (
            <div className="grid grid-cols-[minmax(0,1fr)_140px] gap-4 max-[640px]:grid-cols-1">
              <div>
                <label className={LABEL_CLASS}>Bind host</label>
                <input type="text" value={tcpServerHost} onChange={(event) => setTcpServerHost(event.target.value)} placeholder="0.0.0.0" className={INPUT_CLASS} />
              </div>
              <div>
                <label className={LABEL_CLASS}>Bind port</label>
                <input type="text" value={tcpServerPort} onChange={(event) => setTcpServerPort(event.target.value)} placeholder="8080" className={`${INPUT_CLASS} font-mono`} />
              </div>
            </div>
          )}

          {transportKind === 'udp' && (
            <div className="grid grid-cols-2 gap-4 max-[640px]:grid-cols-1">
              <div>
                <label className={LABEL_CLASS}>Local endpoint</label>
                <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-2">
                  <input type="text" value={udpLocalHost} onChange={(event) => setUdpLocalHost(event.target.value)} placeholder="0.0.0.0" className={INPUT_CLASS} />
                  <input type="text" value={udpLocalPort} onChange={(event) => setUdpLocalPort(event.target.value)} placeholder="14550" className={`${INPUT_CLASS} font-mono`} />
                </div>
              </div>
              <div>
                <label className={LABEL_CLASS}>Remote endpoint (optional)</label>
                <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-2">
                  <input type="text" value={udpRemoteHost} onChange={(event) => setUdpRemoteHost(event.target.value)} placeholder="192.168.1.50" className={INPUT_CLASS} />
                  <input type="text" value={udpRemotePort} onChange={(event) => setUdpRemotePort(event.target.value)} placeholder="14550" className={`${INPUT_CLASS} font-mono`} />
                </div>
              </div>
            </div>
          )}
        </section>

        <section>
          <label className={LABEL_CLASS}>Parser</label>
          <div className="flex flex-wrap gap-2">
            {selectableParsers.map((parser) => (
              <button
                key={parser.id}
                type="button"
                onClick={() => setParserId(parser.id)}
                className={`h-8 rounded-lg border px-3 text-xs font-medium transition-colors ${
                  parserId === parser.id
                    ? 'border-emerald-600 bg-emerald-950/40 text-emerald-300'
                    : 'border-slate-700 bg-slate-950 text-slate-500 hover:border-slate-600 hover:text-slate-300'
                }`}
              >
                {parser.displayName}
              </button>
            ))}
            {selectableParsers.length === 0 && <span className="text-xs text-slate-600">Loading parsers…</span>}
          </div>
        </section>
      </div>

      <footer className="flex justify-end gap-2 border-t border-slate-800 bg-slate-950/40 px-6 py-4">
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button
          variant="primary"
          onClick={() => void handleSubmit()}
          disabled={!name.trim() || saving}
        >
          {saving ? 'Saving…' : isEdit ? 'Save Changes' : 'Create & Connect'}
        </Button>
      </footer>
    </Modal>
  );
}
