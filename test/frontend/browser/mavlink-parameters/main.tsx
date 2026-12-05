import { mockIPC } from '@tauri-apps/api/mocks';
import { deliverSessionEvent, subscribeSessionEvents } from '../sessionEventStream';
import { createRoot } from 'react-dom/client';
import '../../../../src/index.css';
import WorkspaceSidebar from '../../../../src/components/WorkspaceSidebar';
import SessionToolbar from '../../../../src/components/session/SessionToolbar';
import MavlinkParameterPanel from '../../../../src/components/session/mavlink/MavlinkParameterPanel';
import ConfirmDialogHost from '../../../../src/components/ui/ConfirmDialogHost';
import type { MavlinkParameterSetRequest, ProtocolCommandRequest } from '../../../../src/models/session';
import type { ParameterActivity } from '../../../../src/models/parameters';
import type { SessionEvent } from '../../../../src/models/sessionEvents';
import { useSessionEvents } from '../../../../src/services/useSessionEvents';
import { applyTheme } from '../../../../src/services/theme';
import { useSessionStore } from '../../../../src/store/useSessionStore';
import { hammerParameter, hammerParameters, px4Parameters, rcModeMapParameter } from '../../fixtures/parameters';

const data = [...hammerParameters, rcModeMapParameter(), ...px4Parameters,
  { ...px4Parameters[1], name: 'MC_AIRMODE', value: 1 },
  { ...px4Parameters[0], name: 'MC_ROLLRATE_P', value: 0.15 },
];
let lastWrite: MavlinkParameterSetRequest | null = null;
let refreshRequests = 0;
let bulkProgressVerified = false;
const base = { sessionId: 'params', generation: 0 };
const deliver = (event: SessionEvent) => deliverSessionEvent(event);
async function activity(patch: Partial<ParameterActivity>) {
  await deliver({ ...base, name: 'session-mavlink-param-activity', payload: [{ sessionId: 'params', systemId: 2, componentId: 1,
    protocol: 'hammer', state: 'ready', received: data.filter(param => param.systemId === 2).length, total: data.filter(param => param.systemId === 2).length, timestampMs: Date.now(), ...patch }] });
}
mockIPC(async (command, args) => {
  if (subscribeSessionEvents(command, args)) return;
  if (command === 'list_parsers') return [];
  if (command === 'acknowledge_session_events') return;
  if (command !== 'send_session_protocol_command') throw new Error(`Unexpected preview command ${command}`);
  const { request } = args as { request: ProtocolCommandRequest };
  if (request.commandId === 'mavlink.params.refresh') {
    refreshRequests++;
    const system = Number(request.payload?.systemId ?? 1), values = data.filter(param => param.systemId === system);
    await activity({ systemId: system, protocol: system === 1 ? 'standard' : 'hammer', state: 'loading', received: 0, total: values.length });
    if (system === 2) {
      await activity({ state: 'loading', received: 0, transfer: { phase: 'metadata', receivedBytes: 224, totalBytes: 448 } });
      await settle();
      const definitions = document.body.textContent?.includes('Reading definitions…') && document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') === '50';
      await activity({ state: 'loading', received: 0, transfer: { phase: 'values', receivedBytes: 100, totalBytes: 1000 } });
      await settle();
      bulkProgressVerified = Boolean(definitions && document.body.textContent?.includes('Reading values…') && document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') === '10');
    }
    await deliver({ ...base, name: 'session-mavlink-params', payload: values.map((param, index) => ({ ...param, paramIndex: index, paramCount: values.length, timestampMs: Date.now() })) });
    await activity({ systemId: system, protocol: system === 1 ? 'standard' : 'hammer', state: 'ready', received: values.length, total: values.length });
  } else if (request.commandId === 'mavlink.params.set') {
    lastWrite = request.payload as unknown as MavlinkParameterSetRequest;
    const index = data.findIndex(param => param.systemId === lastWrite?.systemId && (param.protocol === 'hammer' ? param.parameterId === lastWrite.parameterId : param.name === lastWrite.name));
    if (index < 0) throw new Error('Unknown parameter');
    data[index] = { ...data[index], value: lastWrite.value, timestampMs: Date.now() };
    await deliver({ ...base, name: 'session-mavlink-params', payload: [data[index]] });
    if (lastWrite.protocol === 'hammer') await activity({ state: 'writing', parameterId: lastWrite.parameterId, requestId: lastWrite.requestId });
  } else if (request.commandId === 'mavlink.params.cancel') await activity({ state: 'ready' });
  else throw new Error(`Unexpected protocol command ${request.commandId}`);
}, { shouldMockEvents: true });
applyTheme('dark');
const store = useSessionStore.getState();
store.addSession({ id: 'params', name: 'Flight controller', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: '127.0.0.1', port: 5760 } });
store.setActiveSession('params');
for (const systemId of [1, 2]) store.applyDecodedMessages([{ sessionId: 'params', messageName: 'HEARTBEAT', messageKey: `HEARTBEAT/${systemId}/1`, timestampMs: Date.now(),
  fields: [{ kind: 'string', key: 'autopilot', value: systemId === 1 ? 'MAV_AUTOPILOT_PX4' : 'MAV_AUTOPILOT_GENERIC' }],
  meta: { systemId, componentId: 1, messageId: 0, packetSequence: 1 } }]);
store.applyMavlinkAutopilotVersions([{ sessionId: 'params', systemId: 1, componentId: 1, flightSwVersion: 0x011100ff,
  major: 1, minor: 17, patch: 0, versionType: 255, vendorId: 26, productId: 1, timestampMs: Date.now() }]);
export function Preview() {
  useSessionEvents();
  return <div className="fixed inset-0 flex flex-col bg-slate-950 text-slate-100">
    <header className="flex h-12 shrink-0 items-center border-b border-slate-800 bg-slate-900 px-5 text-sm font-semibold text-emerald-400">UAV GCS</header>
    <div className="flex min-h-0 flex-1">
      <WorkspaceSidebar section="live" onSelectSection={() => {}} onCreate={() => {}} onEdit={() => {}} activeTool="overview" firmwareFlashing={false} cdcFirmwareRunning={false}
        onSelectTool={() => {}} sidebarCollapsed={false} sidebarWidth={256} onSidebarWidthChange={() => {}} onToggleSidebar={() => {}} onOpenSettings={() => {}} />
      <div id="parameter-preview" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <SessionToolbar sessionId="params" /><div className="flex h-10 shrink-0 items-end gap-6 border-b border-slate-800 px-4 text-xs text-slate-500"><span className="pb-3">Overview</span><span className="pb-3">Messages</span><span className="pb-3">Plot</span><span className="border-b-2 border-emerald-500 pb-3 text-slate-200">Parameters</span></div>
        <div className="min-h-0 flex-1"><MavlinkParameterPanel sessionId="params" /></div>
      </div>
    </div><ConfirmDialogHost />
  </div>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
async function until(check: () => boolean) { for (let index = 0; index < 240; index++) { if (check()) return; await frame(); } throw new Error('Parameter UI did not become ready'); }
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)!;
function change(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));
}
const search = (value: string) => change(document.querySelector<HTMLInputElement>('[aria-label="Search parameters"]')!, value);
async function submit() {
  const previous = lastWrite?.requestId;
  button('Save').click();
  await until(() => Boolean(lastWrite && lastWrite.requestId !== previous));
  await settle();
  if (document.querySelector('[role="alertdialog"]')) throw new Error('Parameter save opened a confirmation dialog');
}
async function run() {
  const result: Record<string, unknown> = {};
  const assert = (condition: boolean, message: string) => { if (!condition) throw new Error(message); };
  try {
    await settle();
    useSessionStore.getState().setSessionStatusLocally('params', 'connected');
    await until(() => Boolean(button('Edit') && !button('Edit').disabled)); await settle();
    assert(refreshRequests === 1, 'Entering Parameters did not request exactly once');
    await until(() => Boolean(document.querySelector('button[title="Mixer Output"]')));
    assert(Boolean(document.querySelector('button[title="Multicopter Rate Control"]')), 'PX4 parameters sharing a prefix did not use defined groups');
    document.querySelector<HTMLButtonElement>('button[title="MC_AIRMODE"]')!.click(); await settle();
    button('Edit').click(); await settle();
    const option = document.querySelector<HTMLSelectElement>('#parameter-option')!;
    const numeric = document.querySelector<HTMLTextAreaElement>('#parameter-draft')!;
    assert(option.value === '1' && numeric.value === '1', 'Current enum selection was not shown');
    change(option, '2'); await settle(); assert(numeric.value === '2', 'Enum selection did not update the numeric input');
    await submit(); assert(lastWrite?.value === 2, 'Enum write changed its numeric representation');
    button('Edit').click(); await settle();
    change(document.querySelector<HTMLTextAreaElement>('#parameter-draft')!, '0'); await settle();
    assert(document.querySelector<HTMLSelectElement>('#parameter-option')!.value === '0', 'Numeric input did not update the enum selection');
    await submit(); assert(lastWrite?.value === 0, 'Direct numeric enum write was not sent'); result.enumsAndDirectSave = true;
    assert(Boolean(document.querySelector('button[title="MPC_XY_VEL_MAX"]')), 'PX4 parameters were not rendered');
    document.querySelector<HTMLButtonElement>('button[title="MPC_XY_VEL_MAX"]')!.click(); await settle();
    button('Edit').click(); await settle(); change(document.querySelector<HTMLTextAreaElement>('#parameter-draft')!, '15');
    await submit();
    assert(lastWrite?.value === 15 && lastWrite.systemId === 1, 'PX4 numeric SET changed type or target'); result.px4 = true;
    change(document.querySelector<HTMLSelectElement>('[aria-label="Parameter device"]')!, 'local:2/1'); await settle();
    await until(() => Boolean(document.querySelector('button[title="system.serial"]'))); await settle();
    assert(refreshRequests === 2, 'Changing devices did not request exactly once'); result.automaticRefresh = true;
    assert(bulkProgressVerified, 'Bulk metadata/value progress was not rendered'); result.bulkProgress = true;
    assert(Boolean(document.querySelector('button[title="control/rate/roll"]')), 'Nested parameter groups are missing'); result.groups = true;
    search('serial'); await settle(); button('Edit').click(); await settle();
    change(document.querySelector<HTMLTextAreaElement>('#parameter-draft')!, '18446744073709551614');
    await submit();
    assert(lastWrite?.value === '18446744073709551614' && lastWrite.parameterId === 120 && lastWrite.systemId === 2, 'UINT64 was rounded or addressed by index');
    assert(!document.body.textContent?.includes('Saved to device'), 'A RAM value falsely confirmed persistence');
    const firstId = lastWrite!.requestId;
    await activity({ state: 'storage-error', parameterId: 120, requestId: firstId, message: 'RAM updated; FRAM save failed' }); await settle();
    assert(document.body.textContent?.includes('RAM updated · save failed') === true, 'Storage failure was not distinguished');
    button('Edit').click(); await settle(); await submit();
    assert(lastWrite!.requestId !== firstId, 'Retry reused the failed SET transaction');
    await activity({ state: 'saved', parameterId: 120, requestId: lastWrite!.requestId }); await settle();
    assert(document.body.textContent?.includes('Saved to device') === true, 'Explicit SET success was not shown'); result.exactValuesAndPersistence = true;
    search('mode_map'); await settle();
    document.querySelector<HTMLButtonElement>('button[title="control.rc_map.mode_map"]')!.click(); await settle();
    button('Edit').click(); await settle();
    const modeOptions = document.querySelectorAll<HTMLSelectElement>('[aria-label="Array enum options"] select');
    assert(modeOptions.length === 6, 'mode_map did not show six element selectors');
    change(modeOptions[0], '5'); await settle();
    const modeValues = document.querySelector<HTMLTextAreaElement>('#parameter-draft')!;
    assert(modeValues.value === '[5,1,2,3,4,5]', 'Array enum selection did not update the complete numeric array');
    change(modeValues, '[0,1,2,3,5,4]'); await settle();
    assert(modeOptions[4].value === '5' && modeOptions[5].value === '4', 'Numeric array input did not update the element selectors');
    await submit();
    assert(lastWrite!.parameterId === 0x702 && lastWrite!.paramType === 'HAMMER_PARAM_TYPE_3' && JSON.stringify(lastWrite!.value) === '[0,1,2,3,5,4]', 'mode_map SET did not preserve the full UINT32 array');
    await activity({ state: 'saved', parameterId: 0x702, requestId: lastWrite!.requestId }); await settle(); result.arrayEnums = true;
    search(''); await settle();
    const extras = Array.from({ length: 5000 }, (_, index) => hammerParameter({ parameterId: 1000 + index, name: `control.rate.roll.test_${index}`, value: index, metadata: {} }));
    await deliver({ ...base, name: 'session-mavlink-params', payload: extras });
    await until(() => Object.keys(useSessionStore.getState().mavlinkParamsBySession.params).length > 5000); await settle();
    const mounted = document.querySelectorAll('[data-testid="parameter-scroll"] button').length;
    assert(mounted < 60, `Too many parameter rows mounted: ${mounted}`); result.virtualRows = mounted;
    search('orientation'); await settle();
    document.querySelector<HTMLButtonElement>('button[title="sensors.imu.orientation"]')!.click(); await settle();
    const detail = document.querySelector<HTMLElement>('[aria-label="Parameter details"]')!;
    assert(getComputedStyle(detail).borderLeftWidth === '1px', 'Wide view did not use a side detail panel');
    const preview = document.querySelector<HTMLElement>('#parameter-preview')!;
    preview.style.maxWidth = '620px'; await settle();
    assert(getComputedStyle(detail).borderTopWidth === '1px' && detail.scrollHeight >= detail.clientHeight, 'Narrow view did not adapt its detail panel');
    assert(preview.scrollWidth <= Math.ceil(preview.getBoundingClientRect().width), 'Narrow view overflows'); result.responsive = true;
    applyTheme('light'); await settle(); assert(document.documentElement.dataset.theme === 'light', 'Theme switch failed');
    applyTheme('dark'); preview.style.maxWidth = ''; await settle(); result.theme = true;
    // Restore the small complete example for the final visual review.
    useSessionStore.getState().clearMavlinkParams('params', null, { systemId: 2, componentId: 1 });
    await deliver({ ...base, name: 'session-mavlink-params', payload: [...hammerParameters, rcModeMapParameter()] });
    search(''); await settle();
    document.querySelector<HTMLButtonElement>('button[title="control.rc_map.mode_map"]')!.click(); await settle();
    button('Edit').click(); await settle();
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  await settle();
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run });
