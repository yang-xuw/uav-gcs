import { mockIPC } from '@tauri-apps/api/mocks';
import { createRoot } from 'react-dom/client';
import '../../../../src/index.css';
import MavlinkParameterPanel from '../../../../src/components/session/mavlink/MavlinkParameterPanel';
import type { ProtocolCommandRequest } from '../../../../src/models/session';
import { createParameterProfile } from '../../../../src/services/mavlink/hammer/parameters/profile';
import { applyTheme } from '../../../../src/services/theme';
import { useSessionStore } from '../../../../src/store/useSessionStore';
import { hammerParameters } from '../../fixtures/parameters';
import { radioHeartbeat } from '../../fixtures/radio';

const params = hammerParameters.map(param => ({ ...param, metadata: { defaultValue: 0, ...param.metadata } }));
const profile = createParameterProfile([
  { ...params[0], value: .8 }, { ...params[1], value: .2 },
  { ...params[5], value: '9007199254740993' }, { ...params[6], value: 'Configured "Hammer"\nBench 2' },
], 'preview-definitions');
profile.parameters.push({ ...profile.parameters[0], name: 'removed.parameter' });
let batchRequests: ProtocolCommandRequest[] = [];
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
const assert = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
async function run() {
  const result: Record<string, unknown> = {};
  try {
    await until(() => Boolean(button('Load file…')));
    button('Load file…')!.click();
    await until(() => Boolean(checkbox('system.serial')));
    assert(batchRequests.length === 0, 'Loading a file wrote parameters');
    assert(checkbox('removed.parameter').disabled && !checkbox('removed.parameter').checked, 'An incompatible field was selected');
    button('Select none')!.click(); await settle();
    assert(button('Apply selected (0)')?.disabled, 'Empty selection could apply');
    checkbox(params[0].name).click(); checkbox('system.serial').click(); await settle();
    store.applyDecodedMessages([radioHeartbeat('params')]);
    button('Apply selected (2)')!.click(); await settle();
    assert(batchRequests.length === 1, 'Apply did not send exactly one batch');
    const writes = batchRequests[0].payload?.writes as Array<{ parameterId: number; value: unknown }>;
    assert(writes.length === 2 && writes[0].parameterId === 42 && writes[1].parameterId === 120, 'Unchecked fields entered the batch');
    assert(writes[1].value === '9007199254740993', 'UINT64 lost precision');
    assert(!document.body.textContent?.includes('Saved and verified'), 'Sending falsely confirmed saving');
    result.selectionAndPrecision = true;
    const batch = useSessionStore.getState().parameterBatchesBySession.params['local:2/1'];
    store.applyParameterBatches([{ ...batch, state: 'failed', timestampMs: Date.now(), message: 'Storage failure on system.serial',
      items: batch.items.map((item, index) => ({ ...item, state: index ? 'storage-error' : 'saved' })) }]);
    await settle();
    assert(document.body.textContent?.includes('Apply failed · 1 / 2 acknowledged.'), 'Partial save was not shown');
    result.partialFailure = true;
    button('Save differences…')!.click(); await until(() => Boolean(exported));
    const backup = JSON.parse(exported);
    assert(backup.parameters.find((entry: { name: string; value: unknown }) => entry.name === 'system.serial')?.value === params[5].value, 'Export used imported values or selection');
    result.export = true;
    // Leave a clean preview with a partial selection for visual review.
    useSessionStore.setState({ parameterBatchesBySession: {} });
    button('Load file…')!.click(); await settle();
    await until(() => Boolean(button('Apply selected (4)')));
    checkbox(params[1].name).click(); await settle();
    batchRequests = [];
    const preview = document.querySelector<HTMLElement>('#profile-preview')!;
    assert(preview.scrollWidth <= Math.ceil(preview.getBoundingClientRect().width), 'Page overflows horizontally');
    for (const theme of ['light', 'dark'] as const) { applyTheme(theme); await settle(); }
    applyTheme(options.get('theme') === 'light' ? 'light' : 'dark');
    result.responsive = true;
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  await settle();
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run });
