import { mockIPC } from '@tauri-apps/api/mocks';
import { deliverSessionEvent, subscribeSessionEvents } from '../sessionEventStream';
import { createRoot } from 'react-dom/client';
import '../../../../src/index.css';
import WorkspaceSidebar from '../../../../src/components/WorkspaceSidebar';
import SessionToolbar from '../../../../src/components/session/SessionToolbar';
import SessionPanelHost from '../../../../src/components/session/workspace/SessionPanelHost';
import SessionTabBar from '../../../../src/components/session/workspace/SessionTabBar';
import { getSessionPanelDescriptor } from '../../../../src/components/session/workspace/sessionPanelRegistry';
import type { ProtocolCommandRequest } from '../../../../src/models/session';
import type { ParameterBatchProgress, ParameterValue } from '../../../../src/models/parameters';
import type { SessionEvent } from '../../../../src/models/sessionEvents';
import { useAutomaticParameters } from '../../../../src/services/mavlink/useAutomaticParameters';
import { useSessionEvents } from '../../../../src/services/useSessionEvents';
import { applyTheme } from '../../../../src/services/theme';
import { useSessionStore } from '../../../../src/store/useSessionStore';
import { tuningDefinitions, tuningParameters } from '../../fixtures/tuning';
import { radioHeartbeat } from '../../fixtures/radio';
import { tuningResponseFrames } from '../../fixtures/tuningResponses';
import { parserDescriptors } from '../../fixtures/sessionContracts.generated';

const sid = 'tuning', target = 'local:2/1', base = { sessionId: sid, generation: 0 };
const records = tuningParameters();
let reads = 0, lastWrites: Array<{ parameterId: number; value: ParameterValue }> = [];
const deliver = (event: SessionEvent) => deliverSessionEvent(event);
async function progress(patch: Partial<ParameterBatchProgress>) {
  const current = useSessionStore.getState().parameterBatchesBySession[sid][target];
  await deliver({ ...base, name: 'session-mavlink-param-batch', payload: [{ ...current, ...patch, timestampMs: Date.now() }] });
}
mockIPC(async (command, args) => {
  if (subscribeSessionEvents(command, args)) return;
  if (command === 'list_parsers') return parserDescriptors;
  if (command === 'acknowledge_session_events') return;
  if (command !== 'send_session_protocol_command') throw new Error(`Unexpected preview command ${command}`);
  const { request } = args as { request: ProtocolCommandRequest };
  if (request.commandId === 'mavlink.params.refresh') {
    reads++;
    await deliver({ ...base, name: 'session-mavlink-param-activity', payload: [{ sessionId: sid, systemId: 2, componentId: 1, protocol: 'hammer', state: 'loading', received: 0, total: records.length, timestampMs: Date.now() }] });
    await deliver({ ...base, name: 'session-mavlink-params', payload: records.map(record => ({ ...record, timestampMs: Date.now() })) });
    await deliver({ ...base, name: 'session-mavlink-param-definitions', payload: [tuningDefinitions()] });
    await deliver({ ...base, name: 'session-mavlink-param-activity', payload: [{ sessionId: sid, systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: records.length, total: records.length, timestampMs: Date.now() }] });
  } else if (request.commandId === 'mavlink.params.batch') {
    const payload = request.payload as { writes: typeof lastWrites; metadataHash: string; purpose: string };
    if (payload.metadataHash !== 'control-schema-1' || payload.purpose !== 'tuning') throw new Error('Missing tuning write policy or metadata hash');
    lastWrites = payload.writes; await progress({ state: 'writing' });
  } else if (request.commandId === 'mavlink.params.batch.cancel') await progress({ state: 'cancelled', message: 'Save stopped' });
  else throw new Error(`Unexpected request ${request.commandId}`);
}, { shouldMockEvents: true });
applyTheme('dark');
const store = useSessionStore.getState();
store.addSession({ id: sid, name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: '127.0.0.1', port: 5760 } });
store.setActiveSession(sid); store.openSessionDynamicPanel(sid, 'mavlink-params'); store.openSessionDynamicPanel(sid, 'mavlink-radio'); store.openSessionDynamicPanel(sid, 'mavlink-tuning');
store.setSessionActivePanel(sid, 'protocol');
const responseStart = Date.now() - 6000;
store.applyDecodedMessages([radioHeartbeat(sid, true), ...Array.from({ length: 301 }, (_, index) => tuningResponseFrames(responseStart + index * 20, index * .02)).flat()]);
const heartbeatTimer = setInterval(() => store.applyDecodedMessages([radioHeartbeat(sid, true), ...tuningResponseFrames(Date.now(), (Date.now() - responseStart) / 1000)]), 40);
export function Preview() {
  useSessionEvents();
  useAutomaticParameters();
  const panel = useSessionStore(state => state.activePanelBySession[sid]!);
  const dynamicPanels = useSessionStore(state => state.dynamicPanelsBySession[sid]);
  return <div className="fixed inset-0 flex flex-col bg-slate-950 text-slate-100">
    <header className="flex h-9 shrink-0 items-center gap-4 border-b border-slate-800 bg-slate-900 px-5 text-xs"><span className="font-semibold text-emerald-400">UAV GCS</span><span className="text-2xs text-slate-500">Tuning preview · simulated armed device</span></header>
    <div className="flex min-h-0 flex-1"><WorkspaceSidebar section="live" onSelectSection={() => {}} onCreate={() => {}} onEdit={() => {}} activeTool="overview" firmwareFlashing={false} cdcFirmwareRunning={false}
      onSelectTool={() => {}} sidebarCollapsed={false} sidebarWidth={256} onSidebarWidthChange={() => {}} onToggleSidebar={() => {}} onOpenSettings={() => {}} />
      <div id="tuning-preview" className="flex min-h-0 min-w-0 flex-1 flex-col"><SessionToolbar sessionId={sid} />
        <SessionTabBar label="Device views" activePanel={panel} basePanels={(['protocol', 'decoded', 'plot'] as const).map(getSessionPanelDescriptor)} dynamicPanels={dynamicPanels}
          onSelectPanel={panel => store.setSessionActivePanel(sid, panel)} onCloseDynamicPanel={panel => store.closeSessionDynamicPanel(sid, panel)} />
        <SessionPanelHost sessionId={sid} activePanel={panel} onOpenDynamicPanel={panel => store.openSessionDynamicPanel(sid, panel)} />
      </div>
    </div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
async function until(check: () => boolean) { for (let i = 0; i < 400; i++) { if (check()) return; await frame(); } throw new Error('Tuning UI did not become ready'); }
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)!;
const control = <T extends HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)!;
function change(label: string, value: string) {
  const element = control<HTMLInputElement>(label);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));
}
const valueOf = (name: string) => lastWrites.find(write => write.parameterId === records.find(record => record.name === name)!.parameterId)?.value;
async function run(section: 'attitude' | 'position' | 'limits' = 'attitude', theme: 'dark' | 'light' = 'dark') {
  const result: Record<string, unknown> = {};
  const assert = (value: boolean, message: string) => { if (!value) throw new Error(message); };
  try {
    await settle(); store.applySessionStatus({ sessionId: sid, status: 'connected' });
    await until(() => Boolean(control('Tuning')));
    assert(reads === 1, 'Overview did not automatically discover the device');
    control<HTMLButtonElement>('Tuning').click();
    await until(() => Boolean(control('Roll Angular rate P')) && !control<HTMLInputElement>('Roll Angular rate P').disabled);
    assert(reads === 1, 'Tuning did not read exactly once');
    await until(() => document.querySelectorAll('.mavlink-response-chart canvas').length === 2);
    await settle();
    const canvas = document.querySelector<HTMLCanvasElement>('.mavlink-response-chart canvas')!;
    const pixels = () => canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    const fingerprint = () => { let hash = 0; for (const value of pixels()) hash = (Math.imul(hash, 31) + value) | 0; return hash; };
    let colored = 0; const initialPixels = pixels();
    for (let i = 0; i < initialPixels.length; i += 4) if (initialPixels[i + 1] > 110 && (initialPixels[i] < 140 && initialPixels[i + 2] > 140 || initialPixels[i] > 210 && initialPixels[i + 2] < 100)) colored++;
    assert(colored > 80, 'The response plot has no visible curve pixels'); result.responsePixels = colored;
    control<HTMLButtonElement>('Pause Attitude plotting').click(); await settle();
    const paused = fingerprint(); await new Promise(resolve => setTimeout(resolve, 180)); await settle();
    assert(fingerprint() === paused, 'Paused response plotting continued updating');
    control<HTMLButtonElement>('Resume Attitude plotting').click(); await new Promise(resolve => setTimeout(resolve, 100)); await settle();
    assert(fingerprint() !== paused, 'Resuming did not restore live response plotting');
    button('Pitch').click(); await settle();
    assert(useSessionStore.getState().tuningConfigurationBySession[sid].targets[target].responses?.attitudeAxis === 1, 'Response axis selection was not retained');
    button('Roll').click(); await settle(); result.responseInteraction = true;

    assert(!document.body.textContent?.includes('Advanced'), 'Advanced settings leaked into the basic UI');
    change('Roll Angular rate P', '1.5'); change('Yaw Attitude P', '3'); await settle();
    assert(!button('Save changes').disabled, 'Armed tuning was blocked'); result.armedEditing = true;
    button('Position & velocity').click(); await settle(); change('X Velocity P', '2.2'); change('Z Position P', '1.5'); await settle();
    await until(() => Boolean(control('Pause Position plotting')));
    assert(Boolean(control('Position and velocity gains')) && document.body.textContent?.includes('Local XYZ · Z up') === true, 'Local axes are not labelled');
    button('Thrust & limits').click(); await settle(); change('Body angular rate', '180'); change('Underactuated tilt', '30'); change('Gravity compensation thrust', '55'); await settle();
    button('Parameters').click(); await until(() => Boolean(control('Search parameters')) && !button('Refresh').disabled);
    button('Tuning').click(); await until(() => Boolean(control('Body angular rate')) && !control<HTMLInputElement>('Body angular rate').disabled);
    assert(control<HTMLInputElement>('Body angular rate').value.startsWith('180'), 'Draft or selected section was lost');
    const readsBeforeSave = reads;
    button('Save changes').click(); await until(() => lastWrites.length > 0);
    assert(lastWrites.length === 7, `Expected 7 writes, got ${lastWrites.length}`);
    assert(JSON.stringify(valueOf('control.pid.rate_kp')) === '[1.5,2,3]', 'Other axes were lost or gains were converted');
    assert(JSON.stringify(valueOf('control.pid.position_kp')) === '[1,1,1.5]', 'Position P array is incomplete');
    assert(Math.abs(Number(valueOf('control.limit.max_rate')) - Math.PI) < 1e-9, 'Angular rate was not saved as rad/s');
    assert(valueOf('control.hover_thrust') === .55, 'Normalized thrust was not preserved');
    button('Parameters').click(); await until(() => Boolean(control('Search parameters')));
    assert(button('Refresh').disabled && reads === readsBeforeSave, 'Navigation interrupted the batch');
    for (const write of lastWrites) records.find(record => record.parameterId === write.parameterId)!.value = write.value;
    await deliver({ ...base, name: 'session-mavlink-params', payload: records.map(record => ({ ...record, timestampMs: Date.now() })) });
    const batch = useSessionStore.getState().parameterBatchesBySession[sid][target];
    await progress({ state: 'complete', items: batch.items.map(item => ({ ...item, state: 'verified' })) });
    button('Tuning').click(); await until(() => Boolean(control('Body angular rate')) && !control<HTMLInputElement>('Body angular rate').disabled);
    assert(Object.keys(useSessionStore.getState().tuningConfigurationBySession[sid].targets[target].edits).length === 0, 'Verified changes remain dirty');
    assert(document.body.textContent?.includes('Saved and verified') === true, 'Save results missing'); result.runtimeSaveAndNavigation = true;
    const container = document.getElementById('tuning-preview')!;
    container.style.maxWidth = '600px'; await settle();
    assert(getComputedStyle(document.querySelector('.tuning-limit-grid')!).gridTemplateColumns.split(' ').length === 1, 'Limits did not stack in a narrow window');
    button('Attitude & rates').click(); await settle();
    assert(container.scrollWidth <= Math.ceil(container.getBoundingClientRect().width), 'Gain matrix or response plots overflow in a narrow window');
    container.style.maxWidth = ''; applyTheme('light'); await settle();
    assert(document.documentElement.dataset.theme === 'light', 'Light theme failed'); result.responsiveAndTheme = true;
    applyTheme(theme); button(section === 'attitude' ? 'Attitude & rates' : section === 'position' ? 'Position & velocity' : 'Thrust & limits').click(); await settle();
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  await settle(); clearInterval(heartbeatTimer);
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run });
