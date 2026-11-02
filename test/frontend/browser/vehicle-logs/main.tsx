import { mockIPC } from '@tauri-apps/api/mocks';
import { createRoot } from 'react-dom/client';
import '@src/index.css';
import MavlinkLogBrowserPanel from '@src/components/session/mavlink/common/MavlinkLogBrowserPanel';
import type { ProtocolCommandRequest, RemoteLogDownloadProgress } from '@src/models/session';
import { applyTheme } from '@src/services/theme';
import { useSessionStore } from '@src/store/useSessionStore';
import { ftpCatalog } from '../../fixtures/ftpLogs.generated';

const sessionId = 'ftp-preview';
const commands: ProtocolCommandRequest[] = [];
let current: RemoteLogDownloadProgress | null = null;
function progress(state: RemoteLogDownloadProgress['state'], received: number, message: string, localPath?: string) {
  if (!current) throw new Error('No active preview download');
  current = { ...current, state, receivedSizeBytes: received, message, localPath,
    missingRanges: received < current.expectedSizeBytes ? [{ start: received, end: current.expectedSizeBytes }] : [] };
  useSessionStore.getState().applyRemoteLogDownloadProgress([current]);
}

mockIPC((command, args) => {
  if (command !== 'send_session_protocol_command') throw new Error(`Unexpected command ${command}`);
  const { request } = args as { request: ProtocolCommandRequest };
  commands.push(request);
  if (request.generation !== 3 || request.payload?.protocol !== 'ftp') throw new Error('Missing FTP connection identity');
  const systemId = Number(request.payload.systemId);
  if (request.commandId === 'mavlink.logs.refresh') {
    useSessionStore.getState().applyRemoteLogCatalog({ sessionId, entries: ftpCatalog.map(entry => ({ ...entry, sessionId, systemId })) });
  } else if (request.commandId === 'mavlink.logs.download') {
    const entry = ftpCatalog.find(entry => entry.logId === request.payload?.logId)!;
    current = { sessionId, systemId, componentId: 2, logId: entry.logId, state: 'downloading',
      expectedSizeBytes: entry.sizeBytes, receivedSizeBytes: 0, missingRanges: [] };
    progress('retrying', 500000, 'Reading missing log data');
  } else if (request.commandId === 'mavlink.logs.cancel') {
    progress('cancelled', current!.receivedSizeBytes, 'Download cancelled');
  } else throw new Error(`Unexpected log request ${request.commandId}`);
});

useSessionStore.getState().addSession({ id: sessionId, name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'serial', port: 'preview', baudRate: 921600 } });
useSessionStore.setState({ sessionStatusById: { [sessionId]: 'connected' }, sessionGenerationById: { [sessionId]: 3 },
  hammerDevicesBySession: { [sessionId]: {
    'local:7/2': { systemId: 7, componentId: 2, features: [] },
    'local:8/2': { systemId: 8, componentId: 2, features: [] },
  } },
});
applyTheme('dark');
Object.assign(window, { logsPreview: {
  commands,
  complete: () => progress('complete', current!.expectedSizeBytes, 'Saved to Documents/uav-gcs/hlg/000010.HLG', '/Documents/uav-gcs/hlg/000010.HLG'),
  theme: applyTheme,
  narrow: () => { document.getElementById('preview')!.style.width = '380px'; },
} });
createRoot(document.getElementById('root')!).render(
  <main className="h-screen bg-slate-950 p-4 text-slate-200">
    <div id="preview" className="mx-auto h-full max-w-full" style={{ width: 1000 }}><MavlinkLogBrowserPanel sessionId={sessionId} /></div>
  </main>,
);
