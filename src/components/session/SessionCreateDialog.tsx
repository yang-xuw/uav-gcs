import { open as openFileDialog } from '@tauri-apps/plugin-dialog';
import { useCallback, useEffect, useRef, useState } from 'react';
import { openSessionArchivePath } from '../../services/SessionArchive';
import { appendAppLog } from '../../store/useAppLogStore';
import { useSessionStore } from '../../store/useSessionStore';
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

const TRANSPORT_KINDS: Array<{ id: TransportConfig['kind']; label: string }> = [
  { id: 'serial', label: 'Serial' },
  { id: 'tcp-client', label: 'TCP Client' },
  { id: 'tcp-server', label: 'TCP Server' },
  { id: 'udp', label: 'UDP' },
  { id: 'file', label: 'File' },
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

type FileSessionKind = 'hlog' | 'ulg' | 'ugs';

const FILE_SESSION_KINDS: Array<{ id: FileSessionKind; label: string }> = [
  { id: 'hlog', label: 'HLOG' },
  { id: 'ulg', label: 'ULG' },
  { id: 'ugs', label: 'UGS' },
];

function inferFileSessionKind(path: string): FileSessionKind {
  const lower = path.trim().toLowerCase();
  if (lower.endsWith('.ugs')) return 'ugs';
  if (lower.endsWith('.ulg') || lower.endsWith('.partial.ulg')) return 'ulg';
  return 'hlog';
}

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

  const [name, setName] = useState('');
  const [transportKind, setTransportKind] = useState<TransportConfig['kind']>('serial');
  const [serialPort, setSerialPort] = useState('');
  const [serialBaud, setSerialBaud] = useState('115200');
  const [serialPorts, setSerialPorts] = useState<SerialPortInfo[]>([]);
  const [serialPortsLoading, setSerialPortsLoading] = useState(false);
  const [serialPortMenuOpen, setSerialPortMenuOpen] = useState(false);
  const [tcpHost, setTcpHost] = useState('127.0.0.1');
  const [tcpPort, setTcpPort] = useState('8080');
  const [tcpServerHost, setTcpServerHost] = useState('0.0.0.0');
  const [tcpServerPort, setTcpServerPort] = useState('8080');
  const [udpLocalHost, setUdpLocalHost] = useState('0.0.0.0');
  const [udpLocalPort, setUdpLocalPort] = useState('14550');
  const [udpRemoteHost, setUdpRemoteHost] = useState('');
  const [udpRemotePort, setUdpRemotePort] = useState('');
  const [filePath, setFilePath] = useState('');
  const [fileSessionKind, setFileSessionKind] = useState<FileSessionKind>('hlog');
  const [parserId, setParserId] = useState('mavlink');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [baudMenuOpen, setBaudMenuOpen] = useState(false);

  const isEdit = !!editSessionId;
  const isFileTransport = transportKind === 'file';
  const selectableParsers = parserDescriptors.filter((p) => p.id !== 'hlog' && p.id !== 'ulg');
  const orderedSessions = sessionOrder
    .map((id) => sessionsById[id])
    .filter(Boolean) as SessionConfig[];
  const defaultSessionName = buildDefaultSessionName(orderedSessions);
  const serialMenuRef = useRef<HTMLDivElement | null>(null);
  const baudMenuRef = useRef<HTMLDivElement | null>(null);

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
    if (!open) return;

    if (!editSessionId) {
      setName(defaultSessionName);
      setTransportKind('serial');
      setSerialPort('');
      setSerialBaud('115200');
      setSerialPorts([]);
      setTcpHost('127.0.0.1');
      setTcpPort('8080');
      setTcpServerHost('0.0.0.0');
      setTcpServerPort('8080');
      setUdpLocalHost('0.0.0.0');
      setUdpLocalPort('14550');
      setUdpRemoteHost('');
      setUdpRemotePort('');
      setFilePath('');
      setFileSessionKind('hlog');
      setParserId('mavlink');
      setError(null);
      setSerialPortMenuOpen(false);
      setBaudMenuOpen(false);
      return;
    }

    const cfg = sessionsById[editSessionId];
    if (!cfg) return;

    setName(cfg.name);
    setTransportKind(cfg.transport.kind);
    setSerialPortMenuOpen(false);
    setBaudMenuOpen(false);

    if (cfg.transport.kind === 'serial') {
      setSerialPort(cfg.transport.port);
      setSerialBaud(String(cfg.transport.baudRate));
    } else if (cfg.transport.kind === 'tcp-client') {
      setTcpHost(cfg.transport.host);
      setTcpPort(String(cfg.transport.port));
    } else if (cfg.transport.kind === 'tcp-server') {
      setTcpServerHost(cfg.transport.host);
      setTcpServerPort(String(cfg.transport.port));
    } else if (cfg.transport.kind === 'udp') {
      setUdpLocalHost(cfg.transport.localHost);
      setUdpLocalPort(String(cfg.transport.localPort));
      setUdpRemoteHost(cfg.transport.remoteHost ?? '');
      setUdpRemotePort(cfg.transport.remotePort == null ? '' : String(cfg.transport.remotePort));
    } else if (cfg.transport.kind === 'file') {
      setFilePath(cfg.transport.path);
      setFileSessionKind(inferFileSessionKind(cfg.transport.path));
    }

    setParserId(cfg.parser.id);
    setError(null);
  }, [open, editSessionId, sessionsById, sessionOrder, defaultSessionName]);

  useEffect(() => {
    if (!open || transportKind !== 'serial') {
      return;
    }

    void refreshSerialPorts();
  }, [open, transportKind, refreshSerialPorts]);

  useEffect(() => {
    if (!serialPortMenuOpen && !baudMenuOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;

      if (serialPortMenuOpen && serialMenuRef.current && !serialMenuRef.current.contains(target)) {
        setSerialPortMenuOpen(false);
      }

      if (baudMenuOpen && baudMenuRef.current && !baudMenuRef.current.contains(target)) {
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
          baudRate: parseInt(serialBaud, 10) || 115200,
        };
      case 'tcp-client':
        return {
          kind: 'tcp-client',
          host: tcpHost || '127.0.0.1',
          port: parseInt(tcpPort, 10) || 8080,
        };
      case 'tcp-server':
        return {
          kind: 'tcp-server',
          host: tcpServerHost || '0.0.0.0',
          port: parseInt(tcpServerPort, 10) || 8080,
        };
      case 'udp': {
        const remoteHost = udpRemoteHost.trim();
        const remotePortText = udpRemotePort.trim();
        const remotePort = Number(remotePortText);
        return {
          kind: 'udp',
          localHost: udpLocalHost.trim() || '0.0.0.0',
          localPort: parseInt(udpLocalPort, 10) || 14550,
          ...(remoteHost && remotePortText && Number.isInteger(remotePort)
            ? { remoteHost, remotePort }
            : {}),
        };
      }
      case 'file':
        return { kind: 'file', path: filePath, readOnly: true };
      default:
        return null;
    }
  };

  const handleBrowseFile = async () => {
    const isUgs = fileSessionKind === 'ugs';
    const isUlg = fileSessionKind === 'ulg';
    const selected = await openFileDialog({
      title: isUgs ? 'Select UGS File' : isUlg ? 'Select ULG File' : 'Select HLOG File',
      filters: [
        isUgs
          ? { name: 'UAV GCS Session', extensions: ['ugs'] }
          : isUlg
            ? { name: 'ULG', extensions: ['ulg'] }
            : { name: 'HLOG', extensions: ['hlog'] },
      ],
      multiple: false,
    });

    if (typeof selected === 'string') {
      setFilePath(selected);
    }
  };

  const handleSubmit = async () => {
    if (!name.trim()) return;

    const transport = buildTransport();
    if (!transport) return;

    if (transport.kind === 'serial' && !transport.port) {
      setError('Serial port is required.');
      return;
    }

    if (
      transport.kind === 'serial'
      && (!Number.isFinite(transport.baudRate) || transport.baudRate <= 0)
    ) {
      setError('Baud rate must be a positive integer.');
      return;
    }

    if (transport.kind === 'file' && !transport.path.trim()) {
      setError('File path is required for file sessions.');
      return;
    }

    if (transport.kind === 'udp') {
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

    if (transport.kind === 'file' && fileSessionKind === 'ugs') {
      if (isEdit) {
        setError('UGS archives can only be opened as new read-only sessions.');
        return;
      }

      setSaving(true);
      setError(null);

      try {
        const result = await openSessionArchivePath(transport.path.trim());
        appendAppLog({
          level: 'info',
          scope: `session:${result.sessionId}`,
          message: `Opened UGS: ${result.name}`,
        });
        onClose();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setSaving(false);
      }
      return;
    }

    const effectiveParserId =
      transport.kind === 'file' ? (fileSessionKind === 'ulg' ? 'ulg' : 'hlog') : parserId;
    const parser = buildParserConfig(effectiveParserId);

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
        setSessionStatusLocally(
          config.id,
          config.transport.kind === 'file' ? 'loading' : 'connecting',
        );
        await connectSession(config.id);
      }

      setActiveSession(config.id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50">
      <div className="bg-slate-900 border border-slate-700 rounded-lg w-[480px] p-6 shadow-xl">
        <h2 className="text-sm font-semibold text-slate-200 mb-4">
          {isEdit ? 'Edit Session' : 'Create Session'}
        </h2>

        {error && (
          <div className="mb-4 bg-red-900/40 border border-red-700 rounded px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}

        <label className="block text-xs text-slate-400 mb-1">Session Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="My Session"
          className="h-9 w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 mb-4 focus:outline-none focus:border-emerald-500"
          autoFocus
          onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
        />

        <label className="block text-xs text-slate-400 mb-1">Transport</label>
        <div className="flex gap-2 mb-3">
          {TRANSPORT_KINDS.map((tk) => (
            <button
              key={tk.id}
              onClick={() => {
                setTransportKind(tk.id);
                if (tk.id === 'file') {
                  setFileSessionKind('hlog');
                  setParserId('hlog');
                } else if (parserId === 'hlog' || parserId === 'ulg') {
                  setParserId('mavlink');
                }
              }}
              className={`px-3 py-1 text-xs rounded border ${
                transportKind === tk.id
                  ? 'bg-emerald-900/40 border-emerald-600 text-emerald-300'
                  : 'border-slate-700 text-slate-500 hover:border-slate-600'
              }`}
            >
              {tk.label}
            </button>
          ))}
        </div>

        {transportKind === 'serial' && (
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div className="min-w-0">
              <label className="block text-xs text-slate-500 mb-1">Port</label>
              <div ref={serialMenuRef} className="relative">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (serialPortsLoading) return;
                      setSerialPortMenuOpen((menuOpen) => !menuOpen);
                      setBaudMenuOpen(false);
                    }}
                    className="min-w-0 h-9 flex-1 bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 text-left focus:outline-none focus:border-emerald-500 hover:border-slate-600 transition-colors"
                    disabled={serialPortsLoading}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="truncate">
                        {serialPortsLoading
                          ? 'Scanning serial ports...'
                          : serialPort || 'Select serial port'}
                      </span>
                      <span className="ml-auto shrink-0 text-slate-500">▾</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => void refreshSerialPorts()}
                    disabled={serialPortsLoading || saving}
                    className="h-9 px-3 text-xs rounded border border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-600 disabled:text-slate-600 disabled:border-slate-800 transition-colors"
                  >
                    {serialPortsLoading ? '...' : 'Refresh'}
                  </button>
                </div>

                {serialPortMenuOpen && !serialPortsLoading && (
                  <div className="absolute left-0 top-full mt-1 z-30 min-w-[26rem] max-w-[32rem] bg-slate-900 border border-slate-700 rounded-lg shadow-2xl overflow-hidden">
                    <div className="max-h-96 overflow-y-auto [&::-webkit-scrollbar]:hidden">
                      {serialPort && !serialPorts.some((port) => port.name === serialPort) && (
                        <button
                          type="button"
                          onClick={() => setSerialPortMenuOpen(false)}
                          className="w-full text-left px-3 py-2.5 border-b border-slate-800 bg-slate-800/70"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="shrink-0 text-sm text-slate-200 font-mono">
                              {serialPort}
                            </span>
                            <span className="truncate text-[11px] text-amber-400">
                              Saved port not currently detected
                            </span>
                          </div>
                        </button>
                      )}

                      {serialPorts.length === 0 ? (
                        <div className="px-3 py-3 text-xs text-slate-500">
                          No serial ports detected.
                        </div>
                      ) : (
                        serialPorts.map((port) => (
                          <button
                            key={port.name}
                            type="button"
                            onClick={() => {
                              setSerialPort(port.name);
                              setSerialPortMenuOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2.5 border-b border-slate-800 last:border-b-0 hover:bg-slate-800 transition-colors ${
                              serialPort === port.name ? 'bg-emerald-900/30' : ''
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <span className="shrink-0 text-sm text-slate-200 font-mono">
                                {port.name}
                              </span>
                              <span className="truncate text-[11px] text-slate-500">
                                {describeSerialPort(port)}
                              </span>
                            </div>
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="min-w-0">
              <label className="block text-xs text-slate-500 mb-1">Baud Rate</label>
              <div
                ref={baudMenuRef}
                className="relative h-9 rounded border border-slate-700 bg-slate-800 focus-within:border-emerald-500"
              >
                <input
                  type="text"
                  value={serialBaud}
                  onChange={(e) => setSerialBaud(e.target.value)}
                  placeholder="115200"
                  className="h-full w-full bg-transparent rounded px-3 py-1.5 pr-11 text-sm text-slate-200 focus:outline-none"
                />

                <button
                  type="button"
                  onClick={() => {
                    setBaudMenuOpen((menuOpen) => !menuOpen);
                    setSerialPortMenuOpen(false);
                  }}
                  className="absolute inset-y-0 right-0 w-10 border-l border-slate-700 text-slate-400 hover:text-slate-200 hover:bg-slate-700/40 transition-colors rounded-r"
                >
                  ▾
                </button>

                {baudMenuOpen && (
                  <div className="absolute left-0 top-full mt-1 z-30 w-full bg-slate-900 border border-slate-700 rounded-lg shadow-2xl overflow-hidden">
                    <div className="max-h-96 overflow-y-auto [&::-webkit-scrollbar]:hidden">
                      {SERIAL_BAUD_OPTIONS.map((baud) => (
                        <button
                          key={baud}
                          type="button"
                          onClick={() => {
                            setSerialBaud(baud);
                            setBaudMenuOpen(false);
                          }}
                          className={`w-full text-left px-3 py-2.5 text-sm font-mono border-b border-slate-800 last:border-b-0 hover:bg-slate-800 transition-colors ${
                            serialBaud === baud
                              ? 'bg-emerald-900/30 text-emerald-300'
                              : 'text-slate-200'
                          }`}
                        >
                          {baud}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {transportKind === 'tcp-client' && (
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Host</label>
              <input
                type="text"
                value={tcpHost}
                onChange={(e) => setTcpHost(e.target.value)}
                placeholder="127.0.0.1"
                className="h-9 w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-500 mb-1">Port</label>
              <input
                type="text"
                value={tcpPort}
                onChange={(e) => setTcpPort(e.target.value)}
                placeholder="8080"
                className="h-9 w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
        )}

        {transportKind === 'tcp-server' && (
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Bind Host</label>
              <input
                type="text"
                value={tcpServerHost}
                onChange={(e) => setTcpServerHost(e.target.value)}
                placeholder="0.0.0.0"
                className="h-9 w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-500 mb-1">Bind Port</label>
              <input
                type="text"
                value={tcpServerPort}
                onChange={(e) => setTcpServerPort(e.target.value)}
                placeholder="8080"
                className="h-9 w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
        )}

        {transportKind === 'udp' && (
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Local</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={udpLocalHost}
                  onChange={(e) => setUdpLocalHost(e.target.value)}
                  placeholder="0.0.0.0"
                  className="h-9 min-w-0 flex-1 bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
                />
                <input
                  type="text"
                  value={udpLocalPort}
                  onChange={(e) => setUdpLocalPort(e.target.value)}
                  placeholder="14550"
                  className="h-9 w-20 bg-slate-800 border border-slate-700 rounded px-2 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-500 mb-1">Remote</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={udpRemoteHost}
                  onChange={(e) => setUdpRemoteHost(e.target.value)}
                  placeholder="192.168.1.50"
                  className="h-9 min-w-0 flex-1 bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
                />
                <input
                  type="text"
                  value={udpRemotePort}
                  onChange={(e) => setUdpRemotePort(e.target.value)}
                  placeholder="14550"
                  className="h-9 w-20 bg-slate-800 border border-slate-700 rounded px-2 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>
          </div>
        )}

        {transportKind === 'file' && (
          <div className="mb-4">
            <label className="block text-xs text-slate-500 mb-1">File Path</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={filePath}
                onChange={(e) => {
                  const nextPath = e.target.value;
                  setFilePath(nextPath);
                  if (!isEdit && nextPath.trim()) {
                    setFileSessionKind(inferFileSessionKind(nextPath));
                  }
                }}
                placeholder={
                  fileSessionKind === 'ugs'
                    ? '/path/to/session.ugs'
                    : fileSessionKind === 'ulg'
                      ? '/path/to/log.ulg'
                    : '/path/to/log.hlog'
                }
                className="h-9 w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />

              <button
                type="button"
                onClick={() => void handleBrowseFile()}
                disabled={saving}
                className="shrink-0 h-9 px-3 text-xs rounded border border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-600 disabled:text-slate-600 disabled:border-slate-800 transition-colors"
              >
                Browse
              </button>
            </div>
          </div>
        )}

        <label className="block text-xs text-slate-400 mb-1">Parser</label>
        {isFileTransport ? (
          <div className="flex gap-2 mb-4">
            {FILE_SESSION_KINDS.map((kind) => (
              <button
                key={kind.id}
                type="button"
                onClick={() => {
                  setFileSessionKind(kind.id);
                  if (kind.id === 'hlog') setParserId('hlog');
                  if (kind.id === 'ulg') setParserId('ulg');
                  if (filePath && inferFileSessionKind(filePath) !== kind.id) {
                    setFilePath('');
                  }
                }}
                disabled={saving || (isEdit && kind.id === 'ugs')}
                className={`px-3 py-1 text-xs rounded border uppercase ${
                  fileSessionKind === kind.id
                    ? 'bg-emerald-900/40 border-emerald-600 text-emerald-300'
                    : 'border-slate-700 text-slate-500 hover:border-slate-600 disabled:text-slate-700 disabled:border-slate-800'
                }`}
              >
                {kind.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex gap-2 mb-4">
            {selectableParsers.map((p) => (
              <button
                key={p.id}
                onClick={() => setParserId(p.id)}
                className={`px-3 py-1 text-xs rounded border uppercase ${
                  parserId === p.id
                    ? 'bg-emerald-900/40 border-emerald-600 text-emerald-300'
                    : 'border-slate-700 text-slate-500 hover:border-slate-600'
                }`}
              >
                {p.displayName}
              </button>
            ))}

            {selectableParsers.length === 0 && (
              <span className="text-xs text-slate-600">Loading parsers...</span>
            )}
          </div>
        )}

        <div className="flex justify-end gap-3 pt-2 border-t border-slate-800">
          <button
            onClick={onClose}
            className="px-4 py-1.5 text-xs text-slate-400 hover:text-slate-200 transition-colors"
          >
            Cancel
          </button>

          <button
            onClick={handleSubmit}
            disabled={!name.trim() || saving || (isFileTransport && !filePath.trim())}
            className="px-4 py-1.5 text-xs bg-emerald-700 hover:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-100 rounded transition-colors"
          >
            {saving ? 'Saving...' : isEdit ? 'Update' : 'Create'}
          </button>
        </div>
      </div>
    </div>
  );
}
