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
import { radioChannels, radioDefinitions, radioHeartbeat, radioParameters } from '../../fixtures/radio';

const sid = 'radio', target = 'local:2/1', base = { sessionId: sid, generation: 0 };
const records = radioParameters();
let reads = 0, lastWrites: Array<{ parameterId: number; value: ParameterValue }> = [], transmitChannels = true;
const deliver = (event: SessionEvent) => deliverSessionEvent(event);
async function progress(patch: Partial<ParameterBatchProgress>) {
  const current = useSessionStore.getState().parameterBatchesBySession[sid][target];
  await deliver({ ...base, name: 'session-mavlink-param-batch', payload: [{ ...current, ...patch, timestampMs: Date.now() }] });
}
mockIPC(async (command, args) => {
  if (subscribeSessionEvents(command, args)) return;
  if (command === 'list_parsers') return [];
  if (command === 'acknowledge_session_events') return;
  if (command !== 'send_session_protocol_command') throw new Error(`Unexpected preview command ${command}`);
  const { request } = args as { request: ProtocolCommandRequest };
  if (request.commandId === 'mavlink.params.refresh') {
    reads++;
    await deliver({ ...base, name: 'session-mavlink-param-activity', payload: [{ sessionId: sid, systemId: 2, componentId: 1, protocol: 'hammer', state: 'loading', received: 0, total: records.length, timestampMs: Date.now() }] });
    await deliver({ ...base, name: 'session-mavlink-params', payload: records.map(record => ({ ...record, timestampMs: Date.now() })) });
    await deliver({ ...base, name: 'session-mavlink-param-definitions', payload: [radioDefinitions()] });
    await deliver({ ...base, name: 'session-mavlink-param-activity', payload: [{ sessionId: sid, systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: records.length, total: records.length, timestampMs: Date.now() }] });
  } else if (request.commandId === 'mavlink.params.batch') {
    const payload = request.payload as { writes: typeof lastWrites; metadataHash: string };
    if (payload.metadataHash !== 'radio-schema-1') throw new Error('Missing metadata hash');
    lastWrites = payload.writes; await progress({ state: 'writing' });
  } else if (request.commandId === 'mavlink.params.batch.cancel') await progress({ state: 'cancelled', message: 'Save stopped' });
  else throw new Error(`Unexpected request ${request.commandId}`);
}, { shouldMockEvents: true });
applyTheme('dark');
const store = useSessionStore.getState();
store.addSession({ id: sid, name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: '127.0.0.1', port: 5760 } });
store.setActiveSession(sid); store.openSessionDynamicPanel(sid, 'mavlink-params'); store.openSessionDynamicPanel(sid, 'mavlink-actuator'); store.openSessionDynamicPanel(sid, 'mavlink-radio');
store.applyDecodedMessages([radioHeartbeat(), radioChannels()]);
const telemetryTimer = setInterval(() => store.applyDecodedMessages([radioHeartbeat(), ...(transmitChannels ? [radioChannels()] : [])]), 200);
export function Preview() {
  useSessionEvents();
  useAutomaticParameters();
  const panel = useSessionStore(state => state.activePanelBySession[sid]!);
  const dynamicPanels = useSessionStore(state => state.dynamicPanelsBySession[sid]);
  return <div className="fixed inset-0 flex flex-col bg-slate-950 text-slate-100">
    <header className="flex h-9 shrink-0 items-center gap-4 border-b border-slate-800 bg-slate-900 px-5 text-xs"><span className="font-semibold text-emerald-400">UAV GCS</span><span className="text-2xs text-slate-500">Radio preview · simulated device</span></header>
    <div className="flex min-h-0 flex-1"><WorkspaceSidebar section="live" onSelectSection={() => {}} onCreate={() => {}} onEdit={() => {}} activeTool="overview" firmwareFlashing={false} cdcFirmwareRunning={false}
      onSelectTool={() => {}} sidebarCollapsed={false} sidebarWidth={256} onSidebarWidthChange={() => {}} onToggleSidebar={() => {}} onOpenSettings={() => {}} />
      <div id="radio-preview" className="flex min-h-0 min-w-0 flex-1 flex-col"><SessionToolbar sessionId={sid} />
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
async function until(check: () => boolean) { for (let i = 0; i < 400; i++) { if (check()) return; await frame(); } throw new Error('Radio UI did not become ready'); }
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)!;
const control = <T extends HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)!;
function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));
}
const valueOf = (name: string) => lastWrites.find(write => write.parameterId === records.find(record => record.name === name)!.parameterId)?.value;
async function run(section: 'mapping' | 'modes' | 'tilt' = 'mapping', theme: 'dark' | 'light' = 'dark') {
  const result: Record<string, unknown> = {};
  const assert = (value: boolean, message: string) => { if (!value) throw new Error(message); };
  try {
    await settle(); store.setSessionStatusLocally(sid, 'connected');
    await until(() => Boolean(control('Roll channel')) && !control<HTMLSelectElement>('Roll channel').disabled);
    assert(reads === 1, 'Radio did not read exactly once');
    assert(document.querySelectorAll('.radio-monitor-row').length === 16, 'Channel monitor incomplete');
    assert(control('Throttle input').textContent === '988', 'Raw channel value is missing');
    change(control('Roll channel'), '2'); change(control('Emergency stop channel'), '0'); await settle();
    assert(Boolean(control('Roll shares its channel')), 'Shared-channel indication missing');
    assert(!button('Save changes').disabled, 'Shared channel mapping was blocked'); result.mapping = true;
    button('Flight modes').click(); await settle();
    change(control('Low mode'), '3'); button('6 bins').click(); await settle();
    change(control('Bin 6 mode'), '4'); await settle();
    assert(control('Nominal switch bins').querySelector('[data-active="true"]')?.textContent?.startsWith('4') === true, 'Live mode bin is incorrect');
    change(control('Preview mode switch'), '-1'); await settle();
    assert(control('Nominal switch bins').querySelector('[data-active="true"]')?.textContent?.startsWith('1') === true, 'Switch preview did not update immediately');
    button('Follow input').click(); result.modeEditing = true;
    button('Tilt controls').click(); await settle(); change(control('Roll rate limit'), '90');
    assert(control<HTMLSelectElement>('Reset Roll / Pitch channel').value === '0', 'Reset switch did not show Disabled');
    change(control('Reset Roll / Pitch channel'), '12'); await settle();
    assert(lastWrites.length === 0, 'Editing the reset channel wrote to the device');
    control<HTMLButtonElement>('Receiver settings').click(); await settle(); change(control('Centered input deadband'), '7.5'); change(control('Receiver port'), '2');
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await settle();
    button('Parameters').click(); await until(() => Boolean(control('Search parameters')) && !button('Refresh').disabled);
    button('Radio').click(); await until(() => Boolean(control('Roll increment channel')) && !control<HTMLButtonElement>('Read radio configuration').disabled);
    assert(control<HTMLInputElement>('Roll rate limit').value.startsWith('90'), 'Draft or selected section was lost');
    assert(control<HTMLSelectElement>('Reset Roll / Pitch channel').value === '12', 'Reset channel draft was lost');
    const readsBeforeSave = reads;
    button('Save changes').click(); await until(() => lastWrites.length > 0);
    assert(lastWrites.length === 7, `Expected 7 writes, got ${lastWrites.length}`);
    assert(valueOf('rc.tilt.reset') === 12, 'Reset channel was not saved using the device parameter ID');
    result.tiltReset = true;
    assert(JSON.stringify(valueOf('rc.mode_map')) === '[3,3,3,2,2,4]', 'Full six-bin array not preserved');
    assert(valueOf('rc.deadband') === .075, 'Deadband was not saved in native units');
    assert(Math.abs((valueOf('control.attitude.tilt_rate') as number[])[0] - Math.PI / 2) < 1e-9, 'Tilt rate not saved as rad/s');
    button('Parameters').click(); await until(() => Boolean(control('Search parameters')));
    assert(button('Refresh').disabled && reads === readsBeforeSave, 'Navigating interrupted the batch with a read');
    for (const write of lastWrites) records.find(record => record.parameterId === write.parameterId)!.value = write.value;
    await deliver({ ...base, name: 'session-mavlink-params', payload: records.map(record => ({ ...record, timestampMs: Date.now() })) });
    const batch = useSessionStore.getState().parameterBatchesBySession[sid][target];
    await progress({ state: 'complete', items: batch.items.map(item => ({ ...item, state: 'verified' })) });
    button('Radio').click(); await until(() => Boolean(control('Roll increment channel')) && !control<HTMLButtonElement>('Read radio configuration').disabled);
    assert(Object.keys(useSessionStore.getState().radioConfigurationBySession[sid].targets[target].edits).length === 0, 'Verified changes were not cleared');
    assert(document.body.textContent?.includes('Receiver settings require restart') === true, 'Restart reminder missing'); result.saveAndNavigation = true;
    button('Mapping').click(); await settle();
    transmitChannels = false;
    await until(() => document.body.textContent?.includes('Telemetry stale') === true);
    assert(control('CH1 raw input').textContent === '—', 'Stale input remained displayed'); transmitChannels = true;
    await until(() => control('CH1 raw input').textContent === '1500'); result.staleTelemetry = true;
    const container = document.getElementById('radio-preview')!;
    button('Tilt controls').click(); await settle();
    container.style.maxWidth = '600px'; await settle();
    assert(getComputedStyle(document.querySelector('.radio-content')!).display === 'block', 'Narrow screen did not stack');
    assert(container.scrollWidth <= Math.ceil(container.getBoundingClientRect().width), 'Narrow screen overflows');
    const resetBounds = control('Reset Roll / Pitch channel').getBoundingClientRect();
    assert(resetBounds.right <= container.getBoundingClientRect().right && resetBounds.width > 0, 'Reset channel control is outside the narrow layout');
    container.style.maxWidth = ''; applyTheme('light'); await settle();
    assert(getComputedStyle(document.querySelector('.radio-workspace')!).backgroundColor !== 'rgb(2, 6, 23)', 'Light theme did not apply'); result.responsiveAndTheme = true;
    applyTheme(theme); button(section === 'mapping' ? 'Mapping' : section === 'modes' ? 'Flight modes' : 'Tilt controls').click(); await settle();
    if (section === 'modes') button('3 positions').click();
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  await settle(); clearInterval(telemetryTimer);
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run });
