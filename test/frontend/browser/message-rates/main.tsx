import { mockIPC } from '@tauri-apps/api/mocks';
import { deliverSessionEvent, subscribeSessionEvents } from '../sessionEventStream';
import { createRoot } from 'react-dom/client';
import '@src/index.css';
import MavlinkDecodedPanel from '@src/components/session/mavlink/common/MavlinkDecodedPanel';
import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import { messageIntervalKey, type MessageIntervalStatus } from '@src/models/mavlink/messageInterval';
import type { ProtocolCommandRequest } from '@src/models/session';
import type { SessionEvent } from '@src/models/sessionEvents';
import { applyTheme } from '@src/services/theme';
import { useSessionEvents } from '@src/services/useSessionEvents';
import { useSessionStore } from '@src/store/useSessionStore';
import { hammerTelemetryMessages } from '../../fixtures/hammerTelemetry.generated';
import { parserDescriptors } from '../../fixtures/sessionContracts.generated';

const requests: ProtocolCommandRequest[] = [];
mockIPC((command, args) => {
  if (subscribeSessionEvents(command, args)) return;
  if (command === 'list_parsers') return parserDescriptors;
  if (command === 'acknowledge_session_events') return;
  if (command === 'send_session_protocol_command') {
    const { request } = args as { request: ProtocolCommandRequest };
    if (request.commandId === 'mavlink.telemetry.interval') { requests.push(request); return; }
  }
  throw new Error(`Unexpected preview command: ${command}`);
}, { shouldMockEvents: true });

const sid = 'telemetry';
const store = useSessionStore.getState();
store.addSession({ id: sid, name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 5760 } });
store.setSessionStatusLocally(sid, 'connected');
store.applySessionPeers(sid, [{ peerId: 'device', peerAddr: '192.168.1.20:14550', connected: true, connectedAtMs: 1, rxBytes: 4096, txBytes: 0 }]);
const now = Date.now();
for (let index = 0; index < 250; index++) {
  store.applyDecodedMessages(hammerTelemetryMessages.map((message, offset) => ({
    ...message, peerAddr: '192.168.1.20:14550', timestampMs: now - 4980 + index * 20,
    meta: { ...message.meta, packetSequence: (index * 3 + offset) % 256 },
  })));
}
const options = new URLSearchParams(location.search);
const theme = options.get('theme') === 'light' ? 'light' : 'dark';
applyTheme(theme);
export function Preview() {
  useSessionEvents();
  return <main className="fixed inset-0 flex min-w-0 flex-col bg-slate-950 text-slate-100">
    <header className="flex h-12 shrink-0 items-center gap-4 border-b border-slate-800 bg-slate-900 px-4 text-sm">
      <strong className="text-emerald-400">UAV GCS</strong><span className="text-slate-400">Flying Hammer · Messages</span>
    </header>
    <div className="min-h-0 flex-1"><MavlinkDecodedPanel sessionId={sid} /></div><ContextMenuHost />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Preview />);

const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
async function until(check: () => boolean) {
  for (let index = 0; index < 200; index++) { if (check()) return; await frame(); }
  throw new Error('Message rate UI did not become ready');
}
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.trim() === label)!;
const text = () => document.body.textContent ?? '';
const assert = (value: unknown, message: string) => { if (!value) throw new Error(message); };
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
async function response(state: MessageIntervalStatus['state'], message?: string) {
  const key = messageIntervalKey({ peerId: 'device', systemId: 7, componentId: 2, messageId: 200003 });
  const pending = useSessionStore.getState().messageIntervalsBySession[sid][key];
  await deliverSessionEvent({ sessionId: sid, generation: 0, name: 'session-mavlink-message-interval',
    payload: [{ ...pending, state, message, timestampMs: Date.now() }] } satisfies SessionEvent);
  await settle();
}
async function open() {
  const motor = [...document.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.startsWith('HAMMER_MOTOR_SETPOINT'))!;
  motor.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 180, clientY: 220 }));
  await until(() => Boolean(button('Set message rate…')));
  assert(button('Copy message JSON'), 'The JSON action was removed');
  button('Set message rate…').click();
  await until(() => Boolean(dialog()));
}
async function run() {
  const result: Record<string, unknown> = {};
  try {
    await until(() => [...document.querySelectorAll('button')].some(element => element.textContent?.startsWith('HAMMER_THRUST_TORQUE_SETPOINT')));
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(element => element.textContent?.startsWith('HAMMER_THRUST_TORQUE_SETPOINT'))!.click();
    await settle();
    await open();
    button('0.5 Hz').click(); await settle(); button('Apply').click(); await settle();
    assert(requests.length === 1 && requests[0].payload?.intervalUs === 2_000_000 && requests[0].payload?.messageId === 200003, 'The wrong message or rate was sent');
    assert(text().includes('Waiting for device acknowledgement') && !text().includes('Accepted ·'), 'IPC completion falsely confirmed the setting');
    await response('accepted');
    assert(text().includes('Accepted · 0.5 Hz'), 'ACK did not update the dialog');
    assert([...document.querySelectorAll('h3')].some(element => element.textContent === 'HAMMER_THRUST_TORQUE_SETPOINT'), 'Right-click changed message selection');
    result.sourceAndAcknowledgement = true;
    button('Stop stream').click(); await settle();
    assert(requests[1].payload?.intervalUs === -1, 'Stop sent the wrong interval');
    await response('accepted');
    assert(text().includes('Stream stopped'), 'Stop acknowledgement was missing');
    button('Restore default').click(); await settle();
    assert(requests[2].payload?.intervalUs === 0, 'Default sent the wrong interval');
    await response('rejected', 'Rate change rejected: UNSUPPORTED');
    assert(text().includes('UNSUPPORTED') && !text().includes('Default rate restored'), 'Rejection was shown as success');
    result.stopDefaultAndRejection = true;
    button('50 Hz').click(); await settle(); button('Apply').click(); await settle();
    await response('unconfirmed', 'No final acknowledgement.');
    assert(button('Restore default').disabled && button('Retry'), 'An unconfirmed operation was not retained');
    button('Retry').click(); await settle();
    assert(requests.at(-1)?.payload?.intervalUs === 20_000, 'Retry changed the interval');
    await response('accepted');
    result.retry = true;
    const surface = dialog();
    for (const selectedTheme of ['light', 'dark'] as const) {
      applyTheme(selectedTheme);
      surface.style.width = '340px'; await settle();
      const bounds = surface.getBoundingClientRect();
      assert(surface.scrollWidth <= surface.clientWidth, 'Dialog overflows at narrow width');
      assert([...surface.querySelectorAll('button')].every(element => element.getBoundingClientRect().right <= bounds.right), 'A dialog action is clipped');
    }
    surface.style.width = options.has('narrow') ? '340px' : '';
    applyTheme(theme);
    useSessionStore.setState({ sessionGenerationById: { [sid]: 1 } }); await settle();
    assert(button('Apply').disabled && text().includes('connection changed'), 'An old dialog could control a new connection');
    useSessionStore.setState({ sessionGenerationById: { [sid]: 0 } }); await settle();
    result.themesAndNarrowLayout = true;
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  await settle();
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run });
