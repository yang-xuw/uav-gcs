import { mockIPC } from '@tauri-apps/api/mocks';
import { createRoot } from 'react-dom/client';
import '@src/index.css';
import SessionPanelHost from '@src/components/session/workspace/SessionPanelHost';
import { getAvailableBaseSessionPanels } from '@src/components/session/workspace/sessionPanelRegistry';
import { applyTheme } from '@src/services/theme';
import { useSessionStore } from '@src/store/useSessionStore';
import { logParameterSnapshots } from '../../fixtures/logParameters.generated';
import { parserDescriptors } from '../../fixtures/sessionContracts.generated';
import type { ParameterProfile } from '@src/models/mavlink/hammer/parameterProfile';

let saved: ParameterProfile | null = null;
let deviceCommands = 0;
mockIPC((command, args) => {
  if (command === 'plugin:dialog|save') return '/preview/log-parameters.json';
  if (command === 'write_parameter_profile') {
    const { content } = args as { content: string };
    saved = JSON.parse(content) as ParameterProfile;
    return;
  }
  if (command === 'send_session_protocol_command') deviceCommands++;
  throw new Error(`Unexpected log preview command ${command}`);
});
const sessionId = 'hlg-preview';
const config = { id: sessionId, name: 'flight.hlg', parser: { id: 'hlg' }, transport: { kind: 'file' as const, path: '/flight.hlg', readOnly: true } };
const store = useSessionStore.getState();
store.addSession(config);
store.setParserDescriptors(parserDescriptors);
store.setSessionActivePanel(sessionId, 'log-params');
for (const snapshot of logParameterSnapshots) store.applyLogParameterSnapshot({ ...snapshot, sessionId, totalCount: snapshot.parameters.length, offset: 0 });
useSessionStore.setState({ sessionStatusById: { [sessionId]: 'ready' } });
const options = new URLSearchParams(location.search);
applyTheme(options.has('light') ? 'light' : 'dark');

export function Preview() {
  const activePanel = useSessionStore(state => state.activePanelBySession[sessionId]);
  const panels = getAvailableBaseSessionPanels({ config, capabilities: parserDescriptors.find(parser => parser.id === 'hlg')!.capabilities });
  return <main id="log-parameter-preview" className="fixed inset-0 mx-auto flex min-w-0 flex-col bg-slate-950 text-slate-100" style={{ maxWidth: options.has('narrow') ? 620 : undefined }}>
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-slate-800 bg-slate-900 px-4 text-sm"><strong className="text-emerald-400">UAV GCS</strong><span>flight.hlg</span></header>
    <nav className="flex shrink-0 gap-4 border-b border-slate-800 px-4 py-2 text-xs">{panels.map(panel =>
      <button key={panel.id} className={activePanel === panel.id ? 'text-emerald-400' : 'text-slate-400'} onClick={() => store.setSessionActivePanel(sessionId, panel.id)}>{panel.label}</button>)}</nav>
    <SessionPanelHost sessionId={sessionId} activePanel={activePanel} onOpenDynamicPanel={panel => store.openSessionDynamicPanel(sessionId, panel)} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
const settle = async () => { await frame(); await frame(); await frame(); };
const check = (value: unknown, message: string) => { if (!value) throw new Error(message); };
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text);
const search = async (value: string) => {
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search parameters"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
};
Object.assign(window, { logParameterPreview: async () => {
  for (let index = 0; index < 180 && !document.querySelector('[aria-label="Parameter snapshot"]'); index++) await frame();
  check(document.querySelector('[aria-label="Parameter groups"]'), 'Shared parameter groups missing');
  check(!button('Refresh') && !button('Edit'), 'Device controls leaked into file view');
  const selector = document.querySelector<HTMLSelectElement>('[aria-label="Parameter snapshot"]')!;
  selector.value = logParameterSnapshots[1].snapshotId;
  selector.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  await search('debug.counter');
  document.querySelector<HTMLButtonElement>('[data-testid="parameter-scroll"] button')!.click(); await settle();
  const detail = document.querySelector('[aria-label="Parameter details"]')!;
  check(detail.textContent?.includes('18446744073709551615'), 'UINT64 lost precision');
  check(detail.textContent?.includes('uint64[2]'), 'Array type missing');
  button('Export parameters…')!.click();
  for (let index = 0; index < 120 && !saved; index++) await frame();
  check(saved?.parameters.length === 9, 'Search reduced exported snapshot');
  check(JSON.stringify(saved?.parameters.find(param => param.name === 'ctrl.attitude.gain')?.value) === '[2.5,"-0",3]', 'Wrong snapshot or negative zero');
  button('Messages')!.click(); await settle();
  check(Object.keys(useSessionStore.getState().decodedGroupsBySession[sessionId] ?? {}).length === 0, 'Parameters became messages');
  button('Parameters')!.click(); await settle();
  check(document.querySelector<HTMLSelectElement>('[aria-label="Parameter snapshot"]')!.value === logParameterSnapshots[1].snapshotId, 'Snapshot choice was lost');
  await search('');
  [...document.querySelectorAll<HTMLButtonElement>('[data-testid="parameter-scroll"] button')].find(button => button.textContent?.includes('ctrl.attitude.gain'))!.click();
  await settle();
  const panel = document.getElementById('log-parameter-preview')!;
  check(panel.scrollWidth <= panel.clientWidth + 1, 'Horizontal layout overflow');
  check(deviceCommands === 0, 'Log view sent a device command');
  return { passed: true, theme: options.has('light') ? 'light' : 'dark', width: panel.clientWidth, parameters: saved?.parameters.length };
} });
