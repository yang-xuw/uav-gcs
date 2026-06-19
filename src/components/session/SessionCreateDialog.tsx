import { useState, useEffect } from 'react';
import { useSessionStore } from '../../store/useSessionStore';
import {
  createSession,
  updateSession,
  type ParserConfig,
  type SessionConfig,
  type TransportConfig,
} from '../../services/SessionBridge';

// ---------------------------------------------------------------------------
// Transport kind registry
// ---------------------------------------------------------------------------

const TRANSPORT_KINDS: Array<{ id: TransportConfig['kind']; label: string }> = [
  { id: 'serial', label: 'Serial' },
  { id: 'tcp-client', label: 'TCP Client' },
  { id: 'udp', label: 'UDP' },
  { id: 'file', label: 'File' },
];

// ---------------------------------------------------------------------------
// Parser config builder (structural, not type-cast)
// ---------------------------------------------------------------------------

function buildParserConfig(id: string): ParserConfig {
  switch (id) {
    case 'raw':
      return { id: 'raw' };
    case 'mavlink':
      return { id: 'mavlink' };
    case 'hlog':
      return { id: 'hlog' };
    default:
      return { id };
  }
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  open: boolean;
  onClose: () => void;
  /** If provided, dialog operates in edit mode for this session id. */
  editSessionId?: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function SessionCreateDialog({ open, onClose, editSessionId }: Props) {
  const parserDescriptors = useSessionStore((s) => s.parserDescriptors);
  const sessionsById = useSessionStore((s) => s.sessionsById);
  const addSession = useSessionStore((s) => s.addSession);
  const replaceSession = useSessionStore((s) => s.replaceSession);
  const setActiveSession = useSessionStore((s) => s.setActiveSession);

  const [name, setName] = useState('');
  const [transportKind, setTransportKind] = useState<TransportConfig['kind']>('serial');
  const [serialPort, setSerialPort] = useState('');
  const [serialBaud, setSerialBaud] = useState('115200');
  const [tcpHost, setTcpHost] = useState('127.0.0.1');
  const [tcpPort, setTcpPort] = useState('8080');
  const [udpLocalHost, setUdpLocalHost] = useState('0.0.0.0');
  const [udpLocalPort, setUdpLocalPort] = useState('14550');
  const [filePath, setFilePath] = useState('');
  const [parserId, setParserId] = useState('mavlink');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const isEdit = !!editSessionId;
  const isFileTransport = transportKind === 'file';
  const selectableParsers = parserDescriptors.filter((p) => p.id !== 'hlog');

  // Prefill on edit.
  useEffect(() => {
    if (!open) return;
    if (!editSessionId) {
      // Reset for create.
      setName('');
      setTransportKind('serial');
      setSerialPort('');
      setSerialBaud('115200');
      setTcpHost('127.0.0.1');
      setTcpPort('8080');
      setUdpLocalHost('0.0.0.0');
      setUdpLocalPort('14550');
      setFilePath('');
      setParserId('mavlink');
      setError(null);
      return;
    }
    const cfg = sessionsById[editSessionId];
    if (!cfg) return;
    setName(cfg.name);
    setTransportKind(cfg.transport.kind);
    if (cfg.transport.kind === 'serial') {
      setSerialPort(cfg.transport.port);
      setSerialBaud(String(cfg.transport.baudRate));
    } else if (cfg.transport.kind === 'tcp-client') {
      setTcpHost(cfg.transport.host);
      setTcpPort(String(cfg.transport.port));
    } else if (cfg.transport.kind === 'udp') {
      setUdpLocalHost(cfg.transport.localHost);
      setUdpLocalPort(String(cfg.transport.localPort));
    } else if (cfg.transport.kind === 'file') {
      setFilePath(cfg.transport.path);
    }
    setParserId(cfg.parser.id);
    setError(null);
  }, [open, editSessionId, sessionsById]);

  if (!open) return null;

  const buildTransport = (): TransportConfig | null => {
    switch (transportKind) {
      case 'serial':
        return { kind: 'serial', port: serialPort || '/dev/ttyACM0', baudRate: parseInt(serialBaud, 10) || 115200 };
      case 'tcp-client':
        return { kind: 'tcp-client', host: tcpHost || '127.0.0.1', port: parseInt(tcpPort, 10) || 8080 };
      case 'udp':
        return { kind: 'udp', localHost: udpLocalHost || '0.0.0.0', localPort: parseInt(udpLocalPort, 10) || 14550 };
      case 'file':
        return { kind: 'file', path: filePath, readOnly: true };
      default:
        return null;
    }
  };

  const handleSubmit = async () => {
    if (!name.trim()) return;

    const transport = buildTransport();
    if (!transport) return;
    if (transport.kind === 'file' && !transport.path.trim()) {
      setError('File path is required for file sessions.');
      return;
    }

    const effectiveParserId = transport.kind === 'file' ? 'hlog' : parserId;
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
      }
      setActiveSession(config.id);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleOverlayClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50"
      onClick={handleOverlayClick}
    >
      <div className="bg-slate-900 border border-slate-700 rounded-lg w-[480px] p-6 shadow-xl">
        <h2 className="text-sm font-semibold text-slate-200 mb-4">
          {isEdit ? 'Edit Session' : 'Create Session'}
        </h2>

        {/* Error */}
        {error && (
          <div className="mb-4 bg-red-900/40 border border-red-700 rounded px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}

        {/* Name */}
        <label className="block text-xs text-slate-400 mb-1">Session Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="My Session"
          className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 mb-4 focus:outline-none focus:border-emerald-500"
          autoFocus
          onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
        />

        {/* Transport kind */}
        <label className="block text-xs text-slate-400 mb-1">Transport</label>
        <div className="flex gap-2 mb-3">
          {TRANSPORT_KINDS.map((tk) => (
            <button
              key={tk.id}
              onClick={() => {
                setTransportKind(tk.id);
                if (tk.id === 'file') {
                  setParserId('hlog');
                } else if (parserId === 'hlog') {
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

        {/* Transport params */}
        {transportKind === 'serial' && (
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Port</label>
              <input
                type="text"
                value={serialPort}
                onChange={(e) => setSerialPort(e.target.value)}
                placeholder="/dev/ttyACM0"
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Baud Rate</label>
              <select
                value={serialBaud}
                onChange={(e) => setSerialBaud(e.target.value)}
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              >
                {['57600', '115200', '921600', '38400', '9600'].map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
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
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Port</label>
              <input
                type="text"
                value={tcpPort}
                onChange={(e) => setTcpPort(e.target.value)}
                placeholder="8080"
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
        )}

        {transportKind === 'udp' && (
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Local Host</label>
              <input
                type="text"
                value={udpLocalHost}
                onChange={(e) => setUdpLocalHost(e.target.value)}
                placeholder="0.0.0.0"
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Local Port</label>
              <input
                type="text"
                value={udpLocalPort}
                onChange={(e) => setUdpLocalPort(e.target.value)}
                placeholder="14550"
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
        )}

        {transportKind === 'file' && (
          <div className="mb-4">
            <label className="block text-xs text-slate-500 mb-1">File Path</label>
            <input
              type="text"
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="/path/to/log.hlog"
              className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
            />
            <p className="text-[10px] text-slate-600 mt-1">
              Use the sidebar "Open HLOG" button to browse files.
            </p>
          </div>
        )}

        <label className="block text-xs text-slate-400 mb-1">Parser</label>
        {isFileTransport ? (
          <div className="flex items-center gap-2 mb-4">
            <span className="px-3 py-1 text-xs rounded border uppercase bg-emerald-900/40 border-emerald-600 text-emerald-300">
              HLOG
            </span>
            <span className="text-[10px] text-slate-500">
              Fixed for file sessions
            </span>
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

        {/* Actions */}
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
