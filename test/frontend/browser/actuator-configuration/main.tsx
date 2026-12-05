import { mockIPC } from '@tauri-apps/api/mocks';
import { deliverSessionEvent, subscribeSessionEvents } from '../sessionEventStream';
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { ArrowHelper, Camera, CircleGeometry, Mesh, Scene, Vector3 } from 'three';
import '../../../../src/index.css';
import WorkspaceSidebar from '../../../../src/components/WorkspaceSidebar';
import SessionToolbar from '../../../../src/components/session/SessionToolbar';
import SessionPanelHost from '../../../../src/components/session/workspace/SessionPanelHost';
import SessionTabBar from '../../../../src/components/session/workspace/SessionTabBar';
import { getSessionPanelDescriptor } from '../../../../src/components/session/workspace/sessionPanelRegistry';
import type { ProtocolCommandRequest } from '../../../../src/models/session';
import type { ParameterBatchProgress, ParameterValue } from '../../../../src/models/parameters';
import type { SessionEvent } from '../../../../src/models/sessionEvents';
import { MOTOR_FIELDS, SERVO_FIELDS } from '../../../../src/models/mavlink/hammer/actuators';
import { useAutomaticParameters } from '../../../../src/services/mavlink/useAutomaticParameters';
import { useSessionEvents } from '../../../../src/services/useSessionEvents';
import { applyTheme } from '../../../../src/services/theme';
import { useSessionStore } from '../../../../src/store/useSessionStore';
import { actuatorDefinitions, actuatorParameters } from '../../fixtures/actuators';
import { SceneSurface } from '@src/components/session/scene/SceneSurface';

type BatchRequest = { batchId: string; systemId: number; componentId: number; baseline: Array<{ parameterId: number; value: ParameterValue }>; writes: Array<{ parameterId: number; value: ParameterValue }> };
let renderedScene: Scene | null = null;
let renderedCamera: Camera | null = null;
const draw = SceneSurface.prototype.draw;
SceneSurface.prototype.draw = function (...args) { renderedScene = args[0]; renderedCamera = args[1]; draw.apply(this, args); };
function motorDirection(index: number): Vector3 | null {
  const motor = renderedScene?.getObjectByName('actuator-model')?.children.find(object => object.userData.owner?.kind === 'motor' && object.userData.owner.index === index);
  return motor ? new Vector3(0, 0, 1).applyQuaternion(motor.quaternion) : null;
}
const data = actuatorParameters(), base = { sessionId: 'actuators', generation: 0 };
if (new URLSearchParams(location.search).has('servo-calibration')) {
  const calibration: Record<number, number> = {
    [SERVO_FIELDS.angle_min_deg.id]: -125, [SERVO_FIELDS.angle_max_deg.id]: 125,
    [SERVO_FIELDS.pulse_min_us.id]: 500, [SERVO_FIELDS.pulse_max_us.id]: 2500, [SERVO_FIELDS.trim_deg.id]: 90,
    [SERVO_FIELDS.angle_min_deg.id + 2]: -10, [SERVO_FIELDS.angle_max_deg.id + 2]: 10, [SERVO_FIELDS.trim_deg.id + 2]: 30,
  };
  for (const parameter of data) if (parameter.parameterId! in calibration) parameter.value = calibration[parameter.parameterId!];
}
const overlappingOrigins = new URLSearchParams(location.search).has('overlap');
if (overlappingOrigins) for (let index = 0; index < 4; index++) {
  const position = data.find(parameter => parameter.parameterId === MOTOR_FIELDS.position.id + index)!.value;
  const origins = data.find(parameter => parameter.parameterId === MOTOR_FIELDS.tilt_origins.id + index)!;
  if (Array.isArray(position) && Array.isArray(origins.value)) origins.value = [...origins.value.slice(0, 3), ...position, ...origins.value.slice(6)];
}
let readCount = 0, lastBatch: BatchRequest | null = null;
const testCommands: ProtocolCommandRequest[] = [];
const deliver = (event: SessionEvent) => deliverSessionEvent(event);
async function progress(patch: Partial<ParameterBatchProgress>) {
  const current = useSessionStore.getState().parameterBatchesBySession.actuators['local:2/1'];
  await deliver({ ...base, name: 'session-mavlink-param-batch', payload: [{ ...current, ...patch, timestampMs: Date.now() }] });
}
async function completeSave() {
  if (!lastBatch) throw new Error('No batch request');
  await progress({ state: 'writing' });
  for (const write of lastBatch.writes) {
    const index = data.findIndex(param => param.parameterId === write.parameterId);
    data[index] = { ...data[index], value: write.value, timestampMs: Date.now() };
  }
  await deliver({ ...base, name: 'session-mavlink-params', payload: data });
  const current = useSessionStore.getState().parameterBatchesBySession.actuators['local:2/1'];
  await progress({ state: 'complete', items: current.items.map(item => ({ ...item, state: 'verified' })) });
}
mockIPC(async (command, args) => {
  if (subscribeSessionEvents(command, args)) return;
  if (command === 'list_parsers') return [];
  if (command === 'acknowledge_session_events') return;
  if (command !== 'send_session_protocol_command') throw new Error(`Unexpected preview command ${command}`);
  const { request } = args as { request: ProtocolCommandRequest };
  if (request.commandId.startsWith('mavlink.actuator-test.')) { testCommands.push(request); return; }
  if (request.commandId === 'mavlink.params.refresh') {
    readCount++;
    await deliver({ ...base, name: 'session-mavlink-param-activity', payload: [{ sessionId: 'actuators', systemId: 2, componentId: 1, protocol: 'hammer', state: 'loading', received: 0, total: data.length, timestampMs: Date.now() }] });
    await deliver({ ...base, name: 'session-mavlink-params', payload: data.map(param => ({ ...param, timestampMs: Date.now() })) });
    await deliver({ ...base, name: 'session-mavlink-param-definitions', payload: [actuatorDefinitions()] });
    await deliver({ ...base, name: 'session-mavlink-param-activity', payload: [{ sessionId: 'actuators', systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: data.length, total: data.length, timestampMs: Date.now() }] });
  } else if (request.commandId === 'mavlink.params.batch') {
    lastBatch = request.payload as unknown as BatchRequest;
    await progress({ state: 'writing' });
  } else if (request.commandId === 'mavlink.params.batch.cancel') await progress({ state: 'cancelled', message: 'Save stopped' });
  else throw new Error(`Unexpected command ${request.commandId}`);
}, { shouldMockEvents: true });
applyTheme('dark');
const store = useSessionStore.getState();
store.addSession({ id: 'actuators', name: 'Flying Hammer', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: '127.0.0.1', port: 5760 } });
store.setActiveSession('actuators');
store.openSessionDynamicPanel('actuators', 'mavlink-params');
store.openSessionDynamicPanel('actuators', 'mavlink-actuator');
function heartbeat() {
  useSessionStore.getState().applyDecodedMessages([{ sessionId: 'actuators', messageName: 'HEARTBEAT', messageKey: 'HEARTBEAT/2/1', timestampMs: Date.now(),
    fields: [{ kind: 'string', key: 'autopilot', value: 'MAV_AUTOPILOT_GENERIC' }, { kind: 'number', key: 'base_mode', value: 0 }],
    meta: { systemId: 2, componentId: 1, messageId: 0, packetSequence: 1 } }]);
}
heartbeat();
const heartbeatTimer = setInterval(heartbeat, 700);
let showConfiguration: (show: boolean) => void;
export function Preview() {
  useSessionEvents();
  useAutomaticParameters();
  const [visible, setVisible] = useState(true);
  useEffect(() => { showConfiguration = setVisible; }, []);
  const activePanel = useSessionStore(state => state.activePanelBySession.actuators!);
  const dynamicPanels = useSessionStore(state => state.dynamicPanelsBySession.actuators);
  return <div className="fixed inset-0 flex flex-col bg-slate-950 text-slate-100">
    <header className="flex h-9 shrink-0 items-center gap-4 border-b border-slate-800 bg-slate-900 px-5 text-xs"><span className="font-semibold text-emerald-400">UAV GCS</span><span className="text-2xs text-slate-500">Configuration preview</span></header>
    <div className="flex min-h-0 flex-1">
      <WorkspaceSidebar section="live" onSelectSection={() => {}} onCreate={() => {}} onEdit={() => {}} activeTool="overview" firmwareFlashing={false} cdcFirmwareRunning={false}
        onSelectTool={() => {}} sidebarCollapsed={false} sidebarWidth={256} onSidebarWidthChange={() => {}} onToggleSidebar={() => {}} onOpenSettings={() => {}} />
      <div id="configuration-preview" className="flex min-h-0 min-w-0 flex-1 flex-col"><SessionToolbar sessionId="actuators" />
        <SessionTabBar label="Device views" activePanel={activePanel} basePanels={(['protocol', 'decoded', 'plot'] as const).map(getSessionPanelDescriptor)} dynamicPanels={dynamicPanels}
          onSelectPanel={panel => store.setSessionActivePanel('actuators', panel)} onCloseDynamicPanel={panel => store.closeSessionDynamicPanel('actuators', panel)} />
        {visible && <SessionPanelHost sessionId="actuators" activePanel={activePanel} onOpenDynamicPanel={panel => store.openSessionDynamicPanel('actuators', panel)} />}
      </div>
    </div>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
async function until(check: () => boolean) { for (let i = 0; i < 400; i++) { if (check()) return; await frame(); } throw new Error('Configuration UI did not become ready'); }
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)!;
const control = <T extends HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)!;
function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  const prototype = element instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true })); element.dispatchEvent(new Event('change', { bubbles: true }));
}
async function page(name: 'Actuator' | 'Parameters') { button(name).click(); await settle(); }
async function select(value: string) { change(control<HTMLSelectElement>('Selected actuator'), value); await settle(); }
async function run(theme: 'dark' | 'light' = 'dark') {
  const result: Record<string, unknown> = {};
  const assert = (condition: boolean, message: string) => { if (!condition) throw new Error(message); };
  try {
    await settle(); useSessionStore.getState().setSessionStatusLocally('actuators', 'connected');
    await until(() => Boolean(control('Selected actuator')) && !control<HTMLButtonElement>('Read actuator configuration').disabled);
    await until(() => Boolean(document.querySelector('.actuator-label'))); await settle();
    assert(readCount === 1, 'Configuration did not load exactly once');
    const canvas = control<HTMLCanvasElement>('Three-dimensional actuator layout');
    const checkServoLabels = () => {
      const area = canvas.getBoundingClientRect();
      const disks = renderedScene!.getObjectByName('actuator-model')!.children.filter(object => object.userData.owner?.kind === 'motor')
        .map(motor => motor.children.find(child => child instanceof Mesh && child.geometry instanceof CircleGeometry) as Mesh<CircleGeometry>);
      const boxes = disks.map(disk => {
        const positions = disk.geometry.getAttribute('position');
        const points = Array.from({ length: positions.count }, (_, index) => {
          const point = new Vector3().fromBufferAttribute(positions, index).applyMatrix4(disk.matrixWorld).project(renderedCamera!);
          return { x: area.left + (point.x + 1) * area.width / 2, y: area.top + (1 - point.y) * area.height / 2 };
        });
        return { left: Math.min(...points.map(point => point.x)), right: Math.max(...points.map(point => point.x)),
          top: Math.min(...points.map(point => point.y)), bottom: Math.max(...points.map(point => point.y)) };
      });
      const labels = [...document.querySelectorAll<HTMLElement>('.actuator-label[aria-label^="Select servo"]')].filter(label => !label.hidden);
      assert(labels.length > 0, 'All servo labels were hidden');
      for (const label of labels) {
        const rect = label.getBoundingClientRect();
        assert(boxes.every(disk => rect.right <= disk.left || rect.left >= disk.right || rect.bottom <= disk.top || rect.top >= disk.bottom), 'Servo label covers a rotor disk');
      }
    };
    if (overlappingOrigins) {
      checkServoLabels();
      for (const deltaY of [-900, 900]) {
        canvas.dispatchEvent(new WheelEvent('wheel', { deltaY, clientX: 500, clientY: 400, bubbles: true, cancelable: true }));
        await settle(); checkServoLabels();
      }
    }
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    let visible = 0; for (let index = 0; index < pixels.length; index += 4) if (pixels[index + 1] > 80 && pixels[index + 3] > 200) visible++;
    assert(visible > 100, 'The actuator scene is blank'); result.webglPixels = visible;
    assert(!control('Layout view'), 'Obsolete camera presets are still visible');
    assert([...document.querySelectorAll('.actuator-axis-label')].map(label => label.textContent).join('') === 'XYZ', 'Body axes are not labelled');
    assert(document.querySelectorAll('[data-spin="cw"]').length === 2 && document.querySelectorAll('[data-spin="ccw"]').length === 2, 'Motor rotation arrows are missing');
    await select('motor:3');
    const bounds = canvas.getBoundingClientRect();
    const capture = canvas.setPointerCapture, release = canvas.releasePointerCapture;
    // Synthetic pointer events have no browser pointer-capture state.
    canvas.setPointerCapture = () => {}; canvas.releasePointerCapture = () => {};
    const pointer = (type: string, x: number, y: number) => canvas.dispatchEvent(new PointerEvent(type, {
      clientX: bounds.left + x, clientY: bounds.top + y, pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true, bubbles: true,
    }));
    for (const [x, y] of [[12, 12], [12, bounds.height - 12], [bounds.width - 12, bounds.height - 12]]) {
      pointer('pointerdown', x, y); pointer('pointerup', x, y); await settle();
      assert(control<HTMLSelectElement>('Selected actuator').value === 'motor:3', 'Blank canvas selected an actuator');
    }
    const rotor = control<HTMLButtonElement>('Select motor 1'), initial = rotor.style.transform;
    pointer('pointerdown', bounds.width / 2, bounds.height / 2);
    pointer('pointermove', bounds.width / 2 + 80, bounds.height / 2);
    pointer('pointerup', bounds.width / 2 + 80, bounds.height / 2); await settle();
    assert(rotor.style.transform !== initial, 'Dragging did not rotate the layout');
    assert(control<HTMLSelectElement>('Selected actuator').value === 'motor:3', 'Dragging selected an actuator');
    if (overlappingOrigins) { checkServoLabels(); result.labelsAvoidRotors = true; }
    canvas.setPointerCapture = capture; canvas.releasePointerCapture = release;
    control<HTMLButtonElement>('Fit actuator layout').click(); await settle(); result.pointerInteraction = true;
    control<HTMLButtonElement>('Output settings').click(); await settle();
    assert(!document.querySelector('#actuator-board'), 'Board selection was not removed');
    const options = document.querySelector<HTMLSelectElement>('#actuator-dshot')!;
    assert([...options.options].map(option => option.value).join(',') === '150,300,600,1200', 'DShot options were not generated from metadata');
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); await settle();
    await select('servo:1');
    const beforePreview = motorDirection(0)!.clone();
    let intermediateUpdates = 0;
    for (const angle of [-50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50]) {
      change(control<HTMLInputElement>('Servo 2 test angle'), String(angle));
      await frame();
      if (motorDirection(0)!.distanceTo(beforePreview) > .01) intermediateUpdates++;
    }
    assert(intermediateUpdates > 2, 'Continuous slider input did not update the model while dragging');
    const finalDirection = new Vector3(Math.sin(50 * Math.PI / 180), 0, Math.cos(50 * Math.PI / 180));
    await until(() => (motorDirection(0)?.distanceTo(finalDirection) ?? Infinity) < 1e-6);
    control<HTMLButtonElement>('Reset actuator test values').click();
    await until(() => (motorDirection(0)?.distanceTo(new Vector3(0, 0, 1)) ?? Infinity) < 1e-6);
    change(control<HTMLInputElement>('Servo 2 test angle'), '30');
    await until(() => Boolean(document.body.textContent?.includes('1667 μs')));
    await until(() => (motorDirection(0)?.distanceTo(new Vector3(.5, 0, Math.sqrt(.75))) ?? Infinity) < 1e-6);
    assert(useSessionStore.getState().configurationBySession.actuators.targets['local:2/1'].preview[1] === 30, 'Preview angle did not persist');
    if (overlappingOrigins) checkServoLabels();
    result.kinematicPreview = true;
    change(control<HTMLInputElement>('Motor 1 test output'), '25'); await settle();
    const motor = renderedScene?.getObjectByName('actuator-model')?.children.find(object => object.userData.owner?.kind === 'motor' && object.userData.owner.index === 0);
    assert(motor?.children.some(child => child instanceof ArrowHelper && child.visible) === true, 'Motor preview did not respond immediately');
    assert(testCommands.length === 0, 'Local preview sent actuator commands');
    button('Send to flight controller').click(); await until(() => testCommands.some(request => request.commandId.endsWith('.start')));
    const start = testCommands[0].payload!;
    assert(Array.isArray(start.motorValue) && start.motorValue[0] === .25, 'Motor target was not sent');
    assert(Array.isArray(start.servoAngle) && Math.abs(Number(start.servoAngle[1]) - Math.PI / 6) < 1e-6, 'Servo target was not converted to radians');
    change(control<HTMLInputElement>('Motor 1 test output'), '40');
    await until(() => testCommands.some(request => request.commandId.endsWith('.update') && Array.isArray(request.payload?.motorValue) && request.payload.motorValue[0] === .4));
    button('Stop sending').click(); await until(() => testCommands.at(-1)?.commandId.endsWith('.stop') === true);
    const stopped = testCommands.length;
    for (let frameIndex = 0; frameIndex < 15; frameIndex++) await frame();
    assert(testCommands.length === stopped, 'Sending continued after stop');
    assert(control<HTMLInputElement>('Motor 1 target').value === '40', 'Stop cleared local preview');
    button('Send to flight controller').click(); await until(() => testCommands.at(-1)?.commandId.endsWith('.start') === true);
    await page('Parameters'); await until(() => testCommands.at(-1)?.commandId.endsWith('.stop') === true);
    await page('Actuator'); await until(() => Boolean(control('Motor 1 test output')));
    assert(button('Send to flight controller').getAttribute('aria-pressed') === 'false', 'Sending resumed after returning to the page');
    result.actuatorTesting = true;
    button('Outputs').click(); await settle();
    assert(document.querySelectorAll('[aria-label="Output connections"] button').length === 12, 'Output map is incomplete');
    button('Layout').click(); await settle(); await select('motor:0');
    change(control<HTMLInputElement>('Position X'), '0.2'); await settle();
    control<HTMLButtonElement>('Move tilt stage 2 up').click(); await settle();
    const values = useSessionStore.getState().configurationBySession.actuators.targets['local:2/1'].edits;
    assert((values[MOTOR_FIELDS.tilt_servos.id] as number[])[0] === 2, 'Chain ordering was lost');
    assert((values[MOTOR_FIELDS.tilt_axes.id] as number[]).slice(0, 3).join(',') === '0,1,0', 'Joint axis did not move with its servo');
    const initialOrigins = data.find(parameter => parameter.parameterId === MOTOR_FIELDS.tilt_origins.id)!.value;
    assert(Array.isArray(initialOrigins) && (values[MOTOR_FIELDS.tilt_origins.id] as number[]).slice(0, 3).join(',') === initialOrigins.slice(3, 6).join(','), 'Joint origin did not move with its servo');
    control<HTMLButtonElement>('Move tilt stage 2 up').click(); await settle();
    change(control<HTMLInputElement>('Tilt stage 1 origin Y'), '-0.125'); await settle();
    await page('Parameters'); await until(() => Boolean(control('Search parameters')));
    assert(readCount === 1, 'Entering Parameters unnecessarily downloaded the same device values again');
    await page('Actuator'); await until(() => Boolean(control('Selected actuator')) && !control<HTMLButtonElement>('Read actuator configuration').disabled);
    assert(control<HTMLInputElement>('Position X').value === '0.2', 'Draft did not survive page navigation');
    await select('servo:1');
    assert(!control('Rotation axis X'), 'The deleted servo geometry editor is still present');
    change(control<HTMLInputElement>('Trim'), '6'); await settle();
    assert(!button('Save changes').disabled, 'Valid configuration could not be saved');
    button('Save changes').click(); await until(() => Boolean(lastBatch));
    assert(lastBatch!.baseline.length === data.length && lastBatch!.writes.length === 3, 'Save did not submit the complete baseline and three edits');
    const origins = lastBatch!.writes.find(write => write.parameterId === 0x0860)?.value;
    assert(Array.isArray(origins) && origins.length === 48 && origins[1] === -.125 && origins[3] === .15, 'Full joint-origin array was not saved at the new stable ID');
    assert(lastBatch!.writes.some(write => write.parameterId === SERVO_FIELDS.trim_deg.id + 1), 'Servo parameter ID was not stable');
    const readsBeforeSaving = readCount;
    await page('Parameters');
    assert(button('Refresh').disabled, 'A parallel read could interrupt saving');
    assert(readCount === readsBeforeSaving, 'Entering Parameters interrupted a save with another read');
    await completeSave(); await settle(); await page('Actuator');
    await until(() => Boolean(document.body.textContent?.includes('Saved and verified')));
    assert(Object.keys(useSessionStore.getState().configurationBySession.actuators.targets['local:2/1'].edits).length === 0, 'Verified edits were not cleared');
    assert(document.body.textContent?.includes('Output settings require restart') === true, 'Output restart reminder missing'); result.batchSave = true;
    showConfiguration(false); await settle(); showConfiguration(true);
    await until(() => Boolean(control('Selected actuator')) && !control<HTMLButtonElement>('Read actuator configuration').disabled);
    assert(control<HTMLSelectElement>('Selected actuator').value === 'servo:1', 'Actuator selection was not restored'); result.navigation = true;
    const preview = document.getElementById('configuration-preview')!;
    preview.style.maxWidth = '600px'; await settle();
    assert(getComputedStyle(document.querySelector('.actuator-content')!).display === 'flex', 'Narrow layout did not stack');
    assert(preview.scrollWidth <= Math.ceil(preview.getBoundingClientRect().width), 'Narrow layout overflows horizontally');
    if (overlappingOrigins) checkServoLabels();
    preview.style.maxWidth = ''; applyTheme('light'); await settle();
    assert(document.documentElement.dataset.theme === 'light', 'Light theme failed'); applyTheme('dark'); await settle(); result.responsiveAndTheme = true;
    await select('motor:0'); control<HTMLButtonElement>('Reset actuator test values').click(); await settle();
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  applyTheme(theme); await settle(); clearInterval(heartbeatTimer);
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
async function runServoCalibration(theme: 'dark' | 'light' = 'dark') {
  const result: Record<string, unknown> = {};
  const assert = (condition: boolean, message: string) => { if (!condition) throw new Error(message); };
  const limited = () => Number.parseFloat(control('Servo 1 limited angle').textContent ?? '');
  try {
    await settle(); useSessionStore.getState().setSessionStatusLocally('actuators', 'connected');
    await until(() => Boolean(control('Servo 1 test angle')) && !control<HTMLButtonElement>('Read actuator configuration').disabled);
    await until(() => Boolean(renderedScene));
    await select('servo:0');
    const slider = control<HTMLInputElement>('Servo 1 test angle');
    assert(slider.min === '-215' && slider.max === '35', 'Trim did not shift the full logical travel');
    assert(control('Servo 1 logical travel').textContent === '-215° to 35°', 'Editor travel differs from test range');
    assert(control<HTMLInputElement>('Minimum angle').value === '-125' && control<HTMLInputElement>('Maximum angle').value === '125', 'Calibration endpoints changed');
    const initialDirection = motorDirection(0)!.clone();
    for (const [angle, pulse] of [[-215, 500], [-90, 1500], [0, 2220], [35, 2500]]) {
      change(slider, String(angle)); await until(() => limited() === angle); await settle();
      assert(control('Servo 1 test').textContent?.includes(`${pulse} μs`) === true, `Wrong pulse at ${angle} degrees`);
      const dot = control('Servo 1 test').querySelector<HTMLElement>('.actuator-test-point')!;
      assert(Math.abs(parseFloat(dot.style.left) - (angle + 215) / 250 * 100) < .01, 'Curve marker uses calibration instead of logical coordinates');
      if (angle === -215) assert(motorDirection(0)!.distanceTo(initialDirection) > .1, 'Extended logical angle did not move the 3D model');
    }
    result.documentedPulses = true;
    change(slider, '-215'); await frame(); await frame();
    assert(limited() > -215, 'Rate limit was bypassed');
    button('Send to flight controller').click();
    await until(() => testCommands.some(request => request.commandId.endsWith('.start')));
    const target = testCommands.find(request => request.commandId.endsWith('.start'))!.payload?.servoAngle;
    assert(Array.isArray(target) && Math.abs(Number(target[0]) + 215 * Math.PI / 180) < 1e-6, 'Sent angle was trimmed, rate limited or clipped to calibration endpoints');
    button('Stop sending').click(); await until(() => testCommands.at(-1)?.commandId.endsWith('.stop') === true);
    result.logicalTargetsSent = true;
    control<HTMLButtonElement>('Reset actuator test values').click(); await until(() => limited() === 0);
    assert(control<HTMLInputElement>('Servo 3 target angle').value === '-20', 'Unreachable logical zero did not reset to the closest endpoint');
    assert(control('Servo 3 limited angle').textContent === '-20.0°', 'Reset preview differs from requested endpoint');
    result.nearestEndpointReset = true;
    const preview = document.getElementById('configuration-preview')!;
    preview.style.maxWidth = '600px'; await settle();
    assert(preview.scrollWidth <= Math.ceil(preview.getBoundingClientRect().width), 'Calibration UI overflows a narrow window');
    preview.style.maxWidth = ''; applyTheme(theme); await settle();
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  clearInterval(heartbeatTimer);
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run, runServoCalibration });
