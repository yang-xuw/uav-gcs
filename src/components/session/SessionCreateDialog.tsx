import { useState } from 'react';
import { useSessionStore } from '../../store/useSessionStore';
import type { ParserConfig, SessionConfig, TransportConfig } from '../../services/SessionBridge';

interface Props {
  open: boolean;
  onClose: () => void;
}

const TRANSPORT_KINDS: Array<{ id: TransportConfig['kind']; label: string }> = [
  { id: 'serial', label: 'Serial' },
  { id: 'tcp-client', label: 'TCP Client' },
  { id: 'udp', label: 'UDP' },
];

export default function SessionCreateDialog({ open, onClose }: Props) {
  const parserDescriptors = useSessionStore((s) => s.parserDescriptors);
  const addSession = useSessionStore((s) => s.addSession);

  const [name, setName] = useState('');
  const [transportKind, setTransportKind] = useState<TransportConfig['kind']>('serial');
  const [serialPort, setSerialPort] = useState('');
  const [serialBaud, setSerialBaud] = useState('115200');
  const [tcpHost, setTcpHost] = useState('');
  const [tcpPort, setTcpPort] = useState('5760');
  const [udpLocalHost, setUdpLocalHost] = useState('0.0.0.0');
  const [udpLocalPort, setUdpLocalPort] = useState('14550');
  const [parserId, setParserId] = useState('mavlink');

  if (!open) return null;

  const handleCreate = () => {
    if (!name.trim()) return;

    let transport: TransportConfig;
    switch (transportKind) {
      case 'serial':
        transport = {
          kind: 'serial',
          port: serialPort || '/dev/ttyACM0',
          baudRate: parseInt(serialBaud, 10) || 115200,
        };
        break;
      case 'tcp-client':
        transport = {
          kind: 'tcp-client',
          host: tcpHost || 'localhost',
          port: parseInt(tcpPort, 10) || 5760,
        };
        break;
      case 'udp':
        transport = {
          kind: 'udp',
          localHost: udpLocalHost || '0.0.0.0',
          localPort: parseInt(udpLocalPort, 10) || 14550,
        };
        break;
      default:
        return;
    }

    const parser: ParserConfig = { id: parserId } as ParserConfig;

    const config: SessionConfig = {
      id: crypto.randomUUID(),
      name: name.trim(),
      transport,
      parser,
    };

    addSession(config);
    onClose();

    // Reset form.
    setName('');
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
        <h2 className="text-sm font-semibold text-slate-200 mb-4">Create Session</h2>

        {/* Name */}
        <label className="block text-xs text-slate-400 mb-1">Session Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="My Session"
          className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 mb-4 focus:outline-none focus:border-emerald-500"
          autoFocus
          onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
        />

        {/* Transport kind */}
        <label className="block text-xs text-slate-400 mb-1">Transport</label>
        <div className="flex gap-2 mb-3">
          {TRANSPORT_KINDS.map((tk) => (
            <button
              key={tk.id}
              onClick={() => setTransportKind(tk.id)}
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
                  <option key={b} value={b}>
                    {b}
                  </option>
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
                placeholder="localhost"
                className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 text-sm text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Port</label>
              <input
                type="text"
                value={tcpPort}
                onChange={(e) => setTcpPort(e.target.value)}
                placeholder="5760"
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

        {/* Parser */}
        <label className="block text-xs text-slate-400 mb-1">Parser</label>
        <div className="flex gap-2 mb-4">
          {parserDescriptors.map((p) => (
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
          {parserDescriptors.length === 0 && (
            <span className="text-xs text-slate-600">Loading parsers...</span>
          )}
        </div>

        {/* Actions */}
        <div className="flex justify-end gap-3 pt-2 border-t border-slate-800">
          <button
            onClick={onClose}
            className="px-4 py-1.5 text-xs text-slate-400 hover:text-slate-200 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleCreate}
            disabled={!name.trim()}
            className="px-4 py-1.5 text-xs bg-emerald-700 hover:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-100 rounded transition-colors"
          >
            Create
          </button>
        </div>
      </div>
    </div>
  );
}
