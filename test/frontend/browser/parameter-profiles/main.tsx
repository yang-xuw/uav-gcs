import { mockIPC } from '@tauri-apps/api/mocks';
import { createRoot } from 'react-dom/client';
import '../../../../src/index.css';
import MavlinkParameterPanel from '../../../../src/components/session/mavlink/MavlinkParameterPanel';
import type { ProtocolCommandRequest } from '../../../../src/models/session';
import { createParameterProfile } from '../../../../src/services/mavlink/hammer/parameters/profile';
import { applyTheme } from '../../../../src/services/theme';
import { useSessionStore } from '../../../../src/store/useSessionStore';
import { hammerParameter, hammerParameters } from '../../fixtures/parameters';
import { radioHeartbeat } from '../../fixtures/radio';

const base = hammerParameters.map(param => ({ ...param, metadata: { defaultValue: 0, ...param.metadata } }));
const geometry = Array.from({ length: 16 }, (_, motor) => [
  { name: 'position', base: 0x800, value: [.4 * Math.cos(motor), .4 * Math.sin(motor), 0], defaults: [0, 0, 0] },
  { name: 'direction', base: 0x810, value: [0, 0, 1], defaults: [0, 0, 1] },
  { name: 'km', base: 0x820, value: motor % 2 ? -.02 : .02, defaults: .02 },
  { name: 'tilt_servos', base: 0x830, value: [1, ...Array<number>(15).fill(0)], defaults: Array<number>(16).fill(0), integer: true },
  { name: 'tilt_ratios', base: 0x840, value: [1, ...Array<number>(15).fill(0)], defaults: Array<number>(16).fill(0) },
  { name: 'tilt_axes', base: 0x850, value: Array.from({ length: 48 }, (_, i) => i % 3 === 0 ? 1 : 0), defaults: Array.from({ length: 48 }, (_, i) => i % 3 === 0 ? 1 : 0) },
  { name: 'tilt_origins', base: 0x860, value: Array<number>(48).fill(0), defaults: Array<number>(48).fill(0) },
].map(field => hammerParameter({
  name: `motor.output[${motor}].${field.name}`, parameterId: field.base + motor,
  paramType: field.integer ? 'HAMMER_PARAM_TYPE_3' : 'HAMMER_PARAM_TYPE_6',
  elementCount: Array.isArray(field.value) ? field.value.length : 1,
  valueSize: (Array.isArray(field.value) ? field.value.length : 1) * 4,
  value: field.value, metadata: { defaultValue: field.defaults },
}))).flat();
const params = [...base, ...geometry].map((param, index, all) => ({ ...param, paramIndex: index, paramCount: all.length }));
const profile = createParameterProfile(params.map(param => {
  if (param.name === base[0].name) return { ...param, value: .8 };
  if (param.name === 'system.serial') return { ...param, value: '9007199254740993' };
  return param;
}), 'preview-definitions', 'all');
profile.parameters.push({ ...profile.parameters[0], name: 'control.removed_gain' });
const batchRequests: ProtocolCommandRequest[] = [];
let exported = '';
mockIPC((command, args) => {
  if (command === 'plugin:dialog|open') return '/tmp/hammer-config.json';
  if (command === 'plugin:dialog|save') return '/tmp/hammer-backup.json';
  if (command === 'read_parameter_profile') return JSON.stringify(profile);
  if (command === 'write_parameter_profile' && args && 'content' in args) {
    exported = String(args.content);
    return;
  }
  if (command === 'send_session_protocol_command') {
    const { request } = args as { request: ProtocolCommandRequest };
    if (request.commandId === 'mavlink.params.batch') { batchRequests.push(request); return; }
  }
  throw new Error(`Unexpected preview command: ${command}`);
});

const store = useSessionStore.getState();
store.addSession({ id: 'params', name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
store.setSessionStatusLocally('params', 'connected');
store.applyDecodedMessages([radioHeartbeat('params')]);
store.applyMavlinkParams(params);
store.applyParameterActivity([{ sessionId: 'params', systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: params.length, total: params.length, timestampMs: Date.now() }]);
store.applyParameterDefinitions([{ sessionId: 'params', systemId: 2, componentId: 1, metadataHash: 'preview-definitions',
  actuatorCapabilities: { state: 'missing', value: null, message: null }, timestampMs: Date.now() }]);

const options = new URLSearchParams(location.search);
applyTheme(options.get('theme') === 'light' ? 'light' : 'dark');
export function Preview() {
  return <main id="profile-preview" className="fixed inset-0 mx-auto flex min-w-0 flex-col bg-slate-950 text-slate-100" style={{ maxWidth: options.get('narrow') ? 620 : undefined }}>
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-slate-800 bg-slate-900 px-4 text-sm"><strong className="text-emerald-400">UAV GCS</strong><span className="text-slate-400">Flying Hammer · Parameters</span></header>
    <div className="min-h-0 flex-1"><MavlinkParameterPanel sessionId="params" /></div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
async function until(check: () => boolean) {
  for (let index = 0; index < 200; index++) { if (check()) return; await frame(); }
  throw new Error('Parameter file UI did not become ready');
}
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label);
const checkbox = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="Apply ${name}"]`)!;
const selectAll = () => document.querySelector<HTMLInputElement>('input[aria-label="Select all compatible parameters"]')!;
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const close = async () => { button('Close preview')!.click(); await settle(); };
const saveButton = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(element => /^Save file \(\d+\)$/.test(element.textContent ?? ''))!;
function inputValue(value: string) {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Filter file parameters"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
function visibleRows() {
  const viewport = document.querySelector<HTMLElement>('[data-parameter-file-scroll]')!.getBoundingClientRect();
  return [...document.querySelectorAll('tbody tr')].filter(row => {
    const bounds = row.getBoundingClientRect();
    return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
  }).length;
}
async function run() {
  const result: Record<string, unknown> = {};
  try {
    await until(() => Boolean(button('Load file…')));
    button('Load file…')!.click();
    await until(() => Boolean(checkbox('control.removed_gain')));
    assert(batchRequests.length === 0, 'Loading a file wrote parameters');
    assert(checkbox('control.removed_gain').disabled && !checkbox('control.removed_gain').checked, 'An incompatible field was selected');
    assert(visibleRows() >= 8, 'Large preview still shows too few rows');
    assert(selectAll().checked && !selectAll().indeterminate, 'Compatible parameters did not start fully selected');
    selectAll().click(); await settle();
    assert(button('Apply selected (0)')?.disabled, 'Empty selection could apply');
    checkbox(params[0].name).click();
    await settle();
    assert(selectAll().indeterminate && !selectAll().checked, 'Partial selection was not indicated');
    inputValue('system.serial'); await settle();
    checkbox('system.serial').click(); await settle();
    store.applyDecodedMessages([radioHeartbeat('params')]);
    button('Apply selected (2)')!.click(); await settle();
    assert(batchRequests.length === 1, 'Apply did not send exactly one batch');
    const writes = batchRequests[0].payload?.writes as Array<{ parameterId: number; value: unknown }>;
    assert(writes.length === 2 && writes[0].parameterId === 42 && writes[1].parameterId === 120, 'Unchecked fields entered the batch');
    assert(writes[1].value === '9007199254740993', 'UINT64 lost precision');
    assert(!document.body.textContent?.includes('Saved and verified'), 'Sending falsely confirmed saving');
    result.selectionAcrossSearch = true;
    await close();
    const batch = useSessionStore.getState().parameterBatchesBySession.params['local:2/1'];
    store.applyParameterBatches([{ ...batch, state: 'failed', timestampMs: Date.now(), message: 'Storage failure on system.serial',
      items: batch.items.map((item, index) => ({ ...item, state: index ? 'storage-error' : 'saved' })) }]);
    await settle();
    assert(document.body.textContent?.includes('Apply failed · 1 / 2 acknowledged.'), 'Closing the preview lost batch progress');
    result.partialFailure = true;

    button('Save differences…')!.click(); await settle();
    assert(dialog() && !exported, 'Export did not wait for preview confirmation');
    assert(visibleRows() >= 8, 'Export preview is too short');
    inputValue('system.serial'); await settle();
    saveButton().click(); await until(() => Boolean(exported));
    const differences = JSON.parse(exported);
    assert(differences.format === 'uav-gcs-parameter-diff' && differences.parameters.length > 1, 'Filtering changed the export');
    assert(differences.parameters.find((entry: { name: string; value: unknown }) => entry.name === 'system.serial')?.value === params[5].value, 'Export used imported values');
    result.differencePreview = true;

    await settle();
    button('Save all…')!.click(); await settle();
    assert(dialog().textContent?.includes(`${params.length} parameters`), 'Full preview omitted parameters');
    button('Next')!.click(); await settle();
    assert(document.querySelector('table')?.textContent?.includes('system.serial'), 'Pagination omitted the last parameters');
    exported = '';
    saveButton().click(); await until(() => Boolean(exported));
    const full = JSON.parse(exported);
    assert(full.format === 'uav-gcs-parameters' && full.parameters.length === params.length, 'Full export omitted default values');
    result.fullExport = true;

    useSessionStore.setState({ parameterBatchesBySession: {} });
    await settle();
    if (options.get('view') === 'all') button('Save all…')!.click();
    else if (options.get('view') === 'diff') button('Save differences…')!.click();
    else button('Load file…')!.click();
    await until(() => Boolean(dialog()));
    if (selectAll()) { checkbox(params[0].name).click(); await settle(); }
    const surface = dialog();
    result.visibleRows = visibleRows();
    for (const theme of ['light', 'dark'] as const) {
      applyTheme(theme);
      surface.style.width = '620px'; surface.style.height = '560px'; await settle();
      assert(surface.scrollWidth <= Math.ceil(surface.getBoundingClientRect().width), 'Preview overflows horizontally');
      assert(visibleRows() >= 4, 'Narrow preview still shows only three rows');
      const footer = surface.querySelector('footer')!.getBoundingClientRect();
      assert(footer.bottom <= surface.getBoundingClientRect().bottom, 'Footer actions are clipped');
    }
    surface.style.width = options.has('narrow') ? '620px' : '';
    surface.style.height = options.has('narrow') ? '560px' : '';
    applyTheme(options.get('theme') === 'light' ? 'light' : 'dark');
    result.responsive = true;
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  await settle();
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run });
