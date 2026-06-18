import { useEffect, useState } from 'react';
import { useUavStore } from './store/useUavStore';
import {
  connect as tauriConnect,
  disconnect as tauriDisconnect,
  sendCommand,
  onConnStatus,
  onTelemetry,
  onBytesReceived,
  onError,
  onLogMsg,
  listSerialPorts,
  setInspectorActive,
  type SerialPortInfo,
} from './services/TauriBridge';
import HudView from './components/HudView';
import MavlinkInspector from './components/MavlinkInspector';
import BootloaderDialog from './components/BootloaderDialog';
import TelemetryPlot from './components/TelemetryPlot';
import { initTelemetryBuffer, teardownTelemetryBuffer } from './services/TelemetryBuffer';
import { Activity, BarChart3, Battery, Signal, Navigation, ShieldAlert, Power, Cable, Wifi, Unplug, ChevronDown, Upload, Layers } from 'lucide-react';
import { MapContainer, TileLayer, Marker, Popup, useMap, LayersControl, LayerGroup } from 'react-leaflet';
import SessionSidebar from './components/session/SessionSidebar';
import SessionWorkspace from './components/session/SessionWorkspace';
import SessionCreateDialog from './components/session/SessionCreateDialog';
import { useSessionEvents } from './services/useSessionEvents';

const COMMON_BAUD_RATES = ['57600', '115200', '921600', '38400', '9600'];

function FixMapCenter() {
  const map = useMap();

  useEffect(() => {
    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 100);

    const handleResize = () => map.invalidateSize();
    window.addEventListener('resize', handleResize);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', handleResize);
    };
  }, [map]);

  return null;
}

export default function App() {
  return <GroundStationApp />;
}

function GroundStationApp() {
  const store = useUavStore();
  const [serialPorts, setSerialPorts] = useState<SerialPortInfo[]>([]);
  const [showSerialPicker, setShowSerialPicker] = useState(false);
  const [serialPort, setSerialPort] = useState('/dev/ttyUSB0');
  const [baudRate, setBaudRate] = useState('57600');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [showInspector, setShowInspector] = useState(false);
  const [showBootloaderDialog, setShowBootloaderDialog] = useState(false);
  const [showPlot, setShowPlot] = useState(false);

  // Phase 2: workspace mode (temporary migration switch)
  const [workspaceMode, setWorkspaceMode] = useState(false);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [editSessionId, setEditSessionId] = useState<string | undefined>(undefined);

  // Wire generic session events into useSessionStore.
  useSessionEvents();

  // Start persistent telemetry recording (survives overlay close)
  useEffect(() => {
    initTelemetryBuffer();
    return () => { teardownTelemetryBuffer(); };
  }, []);

  useEffect(() => {
    const unsubs: (() => void)[] = [];

    onConnStatus((status) => {
      useUavStore.getState().setConnectionStatus(status);
    }).then((u) => unsubs.push(u));

    onTelemetry((data) => {
      useUavStore.getState().updateTelemetry(data);
    }).then((u) => unsubs.push(u));

    onBytesReceived((bytes) => {
      useUavStore.getState().setBytesReceived(bytes);
    }).then((u) => unsubs.push(u));

    onError((msg) => {
      setErrorMsg(msg);
      setTimeout(() => setErrorMsg(null), 5000);
    }).then((u) => unsubs.push(u));

    onLogMsg((msg) => {
      setLogs((prev) => [...prev.slice(-99), msg]);
    }).then((u) => unsubs.push(u));

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, []);

  const handleSerialClick = async () => {
    const ports = await listSerialPorts();
    setSerialPorts(ports);
    if (ports.length > 0) {
      setSerialPort((current) =>
        ports.some((port) => port.name === current) ? current : ports[0].name
      );
    }
    setShowSerialPicker((visible) => !visible);
  };

  const handleSerialConnect = () => {
    const port = serialPort.trim();
    const baud = baudRate.trim();
    if (!port || !baud) {
      setErrorMsg('Please select a serial port and baud rate');
      setTimeout(() => setErrorMsg(null), 5000);
      return;
    }
    setShowSerialPicker(false);
    tauriConnect(`serial:${port}:${baud}`);
  };

  return (
    <div className="fixed inset-0 p-4 flex flex-col gap-4 bg-[#0f172a] text-white overflow-hidden">

      {errorMsg && (
        <div className="absolute top-6 left-1/2 -translate-x-1/2 z-[9999] bg-red-900/90 text-red-200 px-6 py-3 rounded-lg border border-red-700 shadow-2xl text-sm font-mono backdrop-blur">
          {errorMsg}
        </div>
      )}

      {/* Phase 2: workspace mode header */}
      {workspaceMode && (
        <>
          <header className="bg-slate-800 h-16 shrink-0 rounded-xl border border-slate-700 flex items-center justify-between px-6 shadow-lg">
            <div className="flex items-center gap-3 text-violet-400 font-bold text-xl tracking-widest">
              <Layers size={28} />
              <span>Session Workspace <span className="text-slate-500 text-sm">v2</span></span>
            </div>
            <div className="flex items-center gap-4">
              <button
                onClick={() => setShowBootloaderDialog(true)}
                className="flex items-center gap-2 bg-slate-900 px-3 py-2 rounded-lg border border-amber-900/50 hover:bg-amber-900/30 transition-colors"
              >
                <Upload size={16} className="text-amber-400" />
                <span>FLASH</span>
              </button>
              <button
                onClick={() => setWorkspaceMode(false)}
                className="flex items-center gap-2 bg-slate-700 hover:bg-slate-600 px-3 py-1.5 rounded transition-colors text-xs"
              >
                Back to Legacy UI
              </button>
            </div>
          </header>

          <main className="flex-1 flex gap-4 min-h-0">
            <div className="w-56 shrink-0">
              <SessionSidebar
                onCreate={() => {
                  setEditSessionId(undefined);
                  setShowCreateDialog(true);
                }}
                onEdit={(id) => {
                  setEditSessionId(id);
                  setShowCreateDialog(true);
                }}
              />
            </div>
            <section className="flex-1 bg-slate-800 rounded-xl border border-slate-700 overflow-hidden shadow-lg">
              <SessionWorkspace
                onEditSession={(id) => {
                  setEditSessionId(id);
                  setShowCreateDialog(true);
                }}
              />
            </section>
          </main>

          <SessionCreateDialog
            open={showCreateDialog}
            onClose={() => {
              setShowCreateDialog(false);
              setEditSessionId(undefined);
            }}
            editSessionId={editSessionId}
          />

          {showBootloaderDialog && (
            <BootloaderDialog onClose={() => setShowBootloaderDialog(false)} />
          )}
        </>
      )}

      {/* Legacy UI */}
      {!workspaceMode && (
        <>

      <header className="bg-slate-800 h-16 shrink-0 rounded-xl border border-slate-700 flex items-center justify-between px-6 shadow-lg">
        <div className="flex items-center gap-3 text-cyan-400 font-bold text-xl tracking-widest">
          <Navigation size={28} />
          <span>WEB GCS <span className="text-slate-500 text-sm">v1.0</span></span>
        </div>

        <div className="flex items-center gap-6 font-mono text-sm">

          <div className="flex items-center gap-3 bg-slate-900 px-4 py-2 rounded-lg border border-slate-700">

            <div className="flex flex-col text-xs mr-2">
              <div className="flex items-center gap-1">
                <div className={`w-2 h-2 rounded-full ${store.connStatus === 'CONNECTED' ? 'bg-green-500 animate-pulse' : 'bg-red-500'}`}></div>
                <span className="text-slate-400 font-bold">{store.connStatus}</span>
              </div>
              <span className="text-slate-500">RX: {(store.bytesReceived / 1024).toFixed(1)} KB</span>
            </div>

            {store.connStatus === 'DISCONNECTED' ? (
              <>
                <div className="relative">
                  <button
                    onClick={handleSerialClick}
                    className="flex items-center gap-1 bg-slate-700 hover:bg-slate-600 px-3 py-1.5 rounded transition-colors"
                  >
                    <Cable size={16} /> USB <ChevronDown size={12} />
                  </button>

                  {showSerialPicker && (
                    <div className="absolute top-full mt-1 left-0 bg-slate-800 border border-slate-600 rounded-lg p-3 z-50 w-72 shadow-xl">
                      {serialPorts.length > 0 ? (
                        <div className="flex flex-col gap-2">
                          <span className="text-[10px] text-slate-500 uppercase tracking-wider">Available Ports</span>
                          {serialPorts.map((p) => (
                            <button
                              key={p.name}
                              onClick={() => setSerialPort(p.name)}
                              className={`text-left px-3 py-2 rounded text-xs flex flex-col gap-1 transition-colors ${
                                serialPort === p.name
                                  ? 'bg-cyan-900/70 border border-cyan-700'
                                  : 'bg-slate-700 hover:bg-slate-600 border border-transparent'
                              }`}
                            >
                              <span className="text-slate-200 font-mono">{p.name}</span>
                              <span className="text-slate-400 truncate">{p.port_type}</span>
                            </button>
                          ))}
                        </div>
                      ) : (
                        <p className="text-slate-500 text-xs mb-2">No serial devices found</p>
                      )}

                      <div className="mt-2 pt-2 border-t border-slate-700">
                        <span className="text-[10px] text-slate-500 block mb-1">Connection</span>
                        <div className="grid grid-cols-[1fr_5.75rem] gap-1">
                          <input
                            value={serialPort}
                            onChange={(e) => setSerialPort(e.target.value)}
                            className="min-w-0 bg-slate-900 border border-slate-600 rounded px-2 py-1 text-xs text-slate-300 font-mono"
                            placeholder="/dev/ttyUSB0"
                          />
                          <input
                            list="baud-rates"
                            value={baudRate}
                            onChange={(e) => setBaudRate(e.target.value)}
                            className="min-w-0 bg-slate-900 border border-slate-600 rounded px-2 py-1 text-xs text-slate-300 font-mono"
                            placeholder="57600"
                          />
                          <datalist id="baud-rates">
                            {COMMON_BAUD_RATES.map((rate) => (
                              <option key={rate} value={rate} />
                            ))}
                          </datalist>
                          <button
                            onClick={handleSerialConnect}
                            className="col-span-2 bg-cyan-700 hover:bg-cyan-600 px-2 py-1.5 rounded text-xs font-semibold"
                          >
                            Connect
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <button
                  onClick={() => tauriConnect('tcpout:127.0.0.1:8080')}
                  className="flex items-center gap-1 bg-slate-700 hover:bg-slate-600 px-3 py-1.5 rounded transition-colors"
                >
                  <Wifi size={16} /> TCP/UDP
                </button>
              </>
            ) : (
              <button
                onClick={() => tauriDisconnect()}
                className="flex items-center gap-1 bg-red-900/50 hover:bg-red-900 text-red-400 px-3 py-1.5 rounded transition-colors border border-red-800"
              >
                <Unplug size={16} /> Disconnect
              </button>
            )}
          </div>

          <button
            onClick={() => {
              setShowInspector(true);
              setInspectorActive(true);
            }}
            className="flex items-center gap-2 bg-slate-900 px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 transition-colors"
          >
            <Activity size={16} className="text-cyan-400" />
            <span>MAVLink</span>
          </button>

          <button
            onClick={() => setShowBootloaderDialog(true)}
            className="flex items-center gap-2 bg-slate-900 px-3 py-2 rounded-lg border border-amber-900/50 hover:bg-amber-900/30 transition-colors"
          >
            <Upload size={16} className="text-amber-400" />
            <span>FLASH</span>
          </button>

          <button
            onClick={() => setShowPlot(true)}
            className="flex items-center gap-2 bg-slate-900 px-3 py-2 rounded-lg border border-emerald-900/50 hover:bg-emerald-900/30 transition-colors"
          >
            <BarChart3 size={16} className="text-emerald-400" />
            <span>Plot</span>
          </button>

          {/* Phase 2: temporary workspace mode toggle */}
          <button
            onClick={() => setWorkspaceMode((v) => !v)}
            className={`flex items-center gap-2 px-3 py-2 rounded-lg border transition-colors ${
              workspaceMode
                ? 'bg-violet-900/50 border-violet-700 hover:bg-violet-900/70'
                : 'bg-slate-900 border-slate-700 hover:bg-slate-800'
            }`}
            title="Toggle session workspace (Phase 2)"
          >
            <Layers size={16} className={workspaceMode ? 'text-violet-400' : 'text-slate-500'} />
            <span className={workspaceMode ? 'text-violet-300' : 'text-slate-500'}>Workspace</span>
          </button>

          <div className="flex items-center gap-2 border-l border-slate-700 pl-6">
            <Signal className="text-green-400" size={20} />
            <span>GPS: {store.telemetry.gpsCount} SATS</span>
          </div>
          <div className="flex items-center gap-2">
            <Battery className={store.telemetry.battery > 30 ? "text-green-400" : "text-red-500"} size={20} />
            <span>{store.telemetry.battery}%</span>
          </div>
        </div>
      </header>

      <main className="flex-1 flex gap-4 min-h-0">

        <aside className="w-80 shrink-0 flex flex-col gap-4">

          <HudView />

          <div className="bg-slate-800 p-4 rounded-xl border border-slate-700 flex flex-col shadow-lg flex-1 min-h-0 overflow-auto [&::-webkit-scrollbar]:hidden">
            <h3 className="text-slate-400 font-semibold mb-4 text-sm tracking-wider">COMMAND</h3>

            <div className="flex flex-col gap-3">
              <button
                onClick={() => sendCommand(store.telemetry.isArmed ? 'disarm' : 'arm')}
                className={`py-4 rounded-lg flex items-center justify-center gap-3 transition-all font-bold tracking-widest ${
                  store.telemetry.isArmed
                  ? 'bg-red-600 hover:bg-red-500 text-white shadow-[0_0_15px_rgba(220,38,38,0.5)]'
                  : 'bg-slate-700 hover:bg-slate-600 text-slate-300'
                }`}
              >
                <Power size={20} />
                {store.telemetry.isArmed ? 'DISARM' : 'ARM'}
              </button>

              <button
                onClick={() => sendCommand('rtl')}
                className="bg-slate-700 hover:bg-slate-600 py-4 rounded-lg flex items-center justify-center gap-3 font-bold text-slate-300 transition-colors"
              >
                <ShieldAlert size={20} />
                RTL
              </button>
            </div>

            <div className="mt-auto border-t border-slate-700 pt-4">
               <div className="text-xs text-slate-500 mb-1">FLIGHT MODE</div>
               <div className="text-2xl font-mono font-bold text-cyan-400">{store.telemetry.flightMode}</div>
            </div>
          </div>

          {/* Log Panel */}
          <div className="bg-slate-800 rounded-xl border border-slate-700 flex flex-col shadow-lg flex-1 min-h-[120px] overflow-hidden">
            <div className="flex items-center justify-between px-4 py-2 border-b border-slate-700">
              <span className="text-slate-400 text-xs tracking-wider">LOG</span>
              <button
                onClick={() => setLogs([])}
                className="text-slate-600 hover:text-slate-400 text-[10px] transition-colors"
              >
                CLEAR
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2 font-mono text-[11px] leading-relaxed [&::-webkit-scrollbar]:hidden">
              {logs.length === 0 ? (
                <span className="text-slate-600 italic">Ready</span>
              ) : (
                logs.map((msg, i) => (
                  <div key={i} className="text-slate-400 border-b border-slate-800 last:border-0 py-0.5">
                    {msg}
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>

        <section className="flex-1 bg-slate-800 rounded-xl border border-slate-700 overflow-hidden relative shadow-lg">
           <div className="absolute inset-0 pointer-events-none bg-blue-900/10 z-[400]"></div>

          <MapContainer
            center={[30.6586, 104.0648]}
            zoom={15}
            style={{ height: '100%', width: '100%', zIndex: 0 }}
            zoomControl={false}
          >
            <FixMapCenter />

            <LayersControl position="topright">

              <LayersControl.BaseLayer checked name="Street Map">
                <TileLayer
                  url="http://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}"
                  attribution="&copy; Gaode"
                />
              </LayersControl.BaseLayer>

              <LayersControl.BaseLayer name="Satellite">
                <TileLayer
                  url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                  attribution="&copy; Esri"
                />
              </LayersControl.BaseLayer>

              <LayersControl.BaseLayer name="Hybrid (Satellite + Streets)">
                <LayerGroup>
                  <TileLayer
                    url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                  />
                  <TileLayer
                    url="http://webst01.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}"
                  />
                </LayerGroup>
              </LayersControl.BaseLayer>

            </LayersControl>

            <Marker position={[30.6586, 104.0648]}>
              <Popup>UAV Position</Popup>
            </Marker>
          </MapContainer>
        </section>

      </main>

      {showInspector && (
        <MavlinkInspector
          onClose={() => {
            setShowInspector(false);
            setInspectorActive(false);
          }}
        />
      )}

      {!workspaceMode && showBootloaderDialog && (
        <BootloaderDialog onClose={() => setShowBootloaderDialog(false)} />
      )}

      {showPlot && (
        <TelemetryPlot onClose={() => setShowPlot(false)} />
      )}
        </>
      )}
    </div>
  );
}
