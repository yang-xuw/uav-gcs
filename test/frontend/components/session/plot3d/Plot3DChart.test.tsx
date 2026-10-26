import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Plot3DChart from '@src/components/session/plot3d/Plot3DChart';
import { defaultSpatialConfig, inferAttitude, inferPosition } from '@src/components/session/plot3d/config';
import { defaultConfig } from '@src/components/session/plot/flightOverviewPreset';
import { ChannelSampleBuffer, type ChannelSampleMap } from '@src/data/ChannelSampleBuffer';
import type { PlotChartConfig, PlotMessageOption } from '@src/models/plot';
import { DEFAULT_APP_PREFERENCES } from '@src/services/appPreferences';
import { useAppPreferencesStore } from '@src/store/useAppPreferencesStore';
import { buildMessageOptions } from '@src/components/session/plot/channelOptions';
import { hammerTelemetryChannels, hammerTelemetrySamples } from '../../../fixtures/hammerTelemetry.generated';
import { defaultActuationConfig } from '@src/components/session/plot3d/actuation/config';
import { defaultVehicleModels } from '@src/models/vehicleModels/registry';
import { spatialTelemetryMessages } from '../../../fixtures/spatialTelemetry';

const scene = vi.hoisted(() => ({ created: vi.fn(), setData: vi.fn(), setTime: vi.fn(), resetView: vi.fn(), dispose: vi.fn() }));
vi.mock('@src/components/session/plot3d/SpatialScene', () => ({ SpatialScene: class {
  constructor() { scene.created(); }
  setData = scene.setData; setTime = scene.setTime; resetView = scene.resetView; dispose = scene.dispose; resize() {}
} }));

const messages: PlotMessageOption[] = [
  { messageName: 'position', displayName: 'position', fields: ['x', 'y', 'z'].map(key => ({ channelKey: key, fieldKey: key, displayName: key })) },
  { messageName: 'attitude', displayName: 'attitude', fields: ['roll', 'pitch', 'yaw'].map(key => ({ channelKey: key, fieldKey: key, displayName: key, unit: 'deg' })) },
];
const sampleMap: ChannelSampleMap = Object.fromEntries(messages.flatMap(message => message.fields).map(field => [field.channelKey,
  ChannelSampleBuffer.from(Array.from({ length: 101 }, (_, index) => ({ sessionId: 's', channelKey: field.channelKey, timestampMs: index * 100, value: index }))),
]));
const initial: PlotChartConfig = { ...defaultConfig(true), dimension: '3d', spatial: { ...defaultSpatialConfig(false),
  position: inferPosition(messages[0]), attitude: inferAttitude(messages[1]), timeSeconds: 3.25 } };

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useAppPreferencesStore.setState({ preferences: { ...DEFAULT_APP_PREFERENCES } });
});

function Harness({ show = true, initialConfig = initial, save = () => {}, messageOptions = messages, data = sampleMap }: {
  show?: boolean; initialConfig?: PlotChartConfig; save?: (config: PlotChartConfig) => void; messageOptions?: PlotMessageOption[]; data?: ChannelSampleMap;
}) {
  const [config, setConfig] = useState(initialConfig);
  return show && <Plot3DChart sessionId="s" config={config} messageOptions={messageOptions} sampleMap={data}
    sessionStartedAtMs={0} timelineMode="source-relative" clearEpoch={0}
    onConfigChange={next => { save(next); setConfig(next); }} onRemove={() => {}} />;
}

describe('3D chart controls', () => {
  it('configures desired references in the hidden menu without changing measured bindings and preserves them through playback', () => {
    const save = vi.fn();
    render(<Harness messageOptions={[...messages, ...spatialTelemetryMessages]} save={save} />);
    expect(screen.queryByLabelText('Desired position')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chart settings' }));
    fireEvent.click(screen.getByText('Desired pose'));
    fireEvent.change(screen.getByLabelText('Desired position'), { target: { value: 'POSITION_TARGET_LOCAL_NED' } });
    fireEvent.change(screen.getByLabelText('Desired attitude'), { target: { value: 'ATTITUDE_TARGET' } });
    const saved = () => save.mock.lastCall![0].spatial;
    expect(saved().position).toEqual(initial.spatial!.position);
    expect(saved().attitude).toEqual(initial.spatial!.attitude);
    expect(saved().desired).toMatchObject({
      position: { frame: 'ned', validity: { kind: 'mavlink-position', mask: 'mavlink.POSITION_TARGET_LOCAL_NED.type_mask', frame: 'mavlink.POSITION_TARGET_LOCAL_NED.coordinate_frame' } },
      attitude: { kind: 'quaternion', bodyFrame: 'frd', w: 'mavlink.ATTITUDE_TARGET.q_0', validity: { kind: 'mavlink-attitude' } },
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.change(screen.getByRole('slider'), { target: { value: '4.25' } });
    fireEvent.pointerUp(screen.getByRole('slider'));
    expect(saved().timeSeconds).toBe(4.25);
    expect(saved().desired.attitude.messageName).toBe('ATTITUDE_TARGET');
  });
  it('keeps a captured model inspectable without telemetry and identifies the neutral preview without reporting zero targets', () => {
    render(<Harness data={{}} initialConfig={{ ...initial, spatial: { ...initial.spatial!,
      actuation: { ...defaultActuationConfig(), model: 'actuator',
        geometry: { label: 'Captured airframe', capturedAt: '', metadataHash: null,
          geometry: { servoCount: 1, motors: [{ index: 0, position: [.3, 0, 0], direction: [0, 0, 1], km: .03,
            joints: [{ servo: 1, axis: [0, 0, 1], origin: [0, 0, 0], ratio: 1 }] }] } },
        servos: { enabled: true, messageName: 'servo', fields: ['s1'], count: '', clock: '', unit: 'rad' },
      } } }} />);
    expect(screen.queryByRole('button', { name: 'Configure 3D references' })).toBeNull();
    expect(screen.getByText('Position + Attitude unavailable at this time · Model at origin · Neutral model attitude')).toBeTruthy();
    expect(screen.getByText('Missing servo targets · affected joints shown at neutral angles.')).toBeTruthy();
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(screen.queryByText('S1 0.0°')).toBeNull();
  });
  it('uses MAVLink conventions for new live-message bindings and can restore saved overrides explicitly', () => {
    useAppPreferencesStore.getState().updatePreferences({ plot3DWorldFrame: 'enu', plot3DBodyFrame: 'flu', plot3DRotationDirection: 'world-to-body' });
    const save = vi.fn();
    render(<Harness initialConfig={{ ...initial, spatial: defaultSpatialConfig(false) }} messageOptions={spatialTelemetryMessages} save={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chart settings' }));
    fireEvent.change(screen.getByLabelText('Position'), { target: { value: 'LOCAL_POSITION_NED' } });
    fireEvent.change(screen.getByLabelText('Attitude'), { target: { value: 'ATTITUDE' } });
    const latest = () => save.mock.lastCall![0].spatial;
    expect(latest()).toMatchObject({ position: { frame: 'ned', unit: 'm' },
      attitude: { frame: 'ned', bodyFrame: 'frd', direction: 'body-to-world', unit: 'rad' } });
    fireEvent.change(screen.getByLabelText('Body axes'), { target: { value: 'flu' } });
    fireEvent.change(screen.getByLabelText('Angle unit'), { target: { value: 'deg' } });
    expect(latest().attitude).toMatchObject({ bodyFrame: 'flu', unit: 'deg' });
    fireEvent.click(screen.getByRole('button', { name: 'Use MAVLink attitude convention' }));
    expect(latest().attitude).toMatchObject({ bodyFrame: 'frd', unit: 'rad' });
    expect(screen.queryByRole('button', { name: 'Use MAVLink attitude convention' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Position axes'), { target: { value: 'enu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use MAVLink position convention' }));
    expect(latest().position.frame).toBe('ned');
    fireEvent.change(screen.getByLabelText('Attitude'), { target: { value: 'ATTITUDE_TARGET' } });
    expect(latest().attitude).toMatchObject({ kind: 'quaternion', w: 'mavlink.ATTITUDE_TARGET.q_0', z: 'mavlink.ATTITUDE_TARGET.q_3' });
  });
  it('offers registered default models and preserves unavailable IDs until a replacement is selected', () => {
    const save = vi.fn();
    render(<Harness initialConfig={{ ...initial, spatial: { ...initial.spatial!,
      actuation: { ...defaultActuationConfig(), defaultModelId: 'future-model' } } }} save={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chart settings' }));
    const choice = screen.getByLabelText('Model') as HTMLSelectElement;
    expect(choice.value).toBe('default:future-model');
    expect(screen.getByRole('status').textContent).toBe('Model unavailable. Showing Quadrotor(default).');
    expect([...choice.options].map(option => option.textContent)).toEqual([...defaultVehicleModels.map(model => model.name), 'future-model (unavailable)']);
    for (const model of defaultVehicleModels) {
      fireEvent.change(choice, { target: { value: `default:${model.id}` } });
      expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ spatial: expect.objectContaining({
        actuation: expect.objectContaining({ model: 'generic', defaultModelId: model.id }), timeSeconds: 3.25,
      }) }));
    }
    expect(screen.queryByText('future-model (unavailable)')).toBeNull();
  });
  it('plays target messages without position or attitude and keeps layer controls inside chart settings', async () => {
    const data = Object.fromEntries(hammerTelemetrySamples.map(sample => [sample.channelKey, ChannelSampleBuffer.from([
      { ...sample, timestampMs: 1000 }, { ...sample, timestampMs: 2000, value: sample.channelKey.endsWith('time_boot_ms') ? sample.value + 1000 : sample.value },
    ])]));
    render(<Harness initialConfig={{ ...initial, spatial: defaultSpatialConfig(false) }}
      messageOptions={buildMessageOptions(hammerTelemetryChannels, data)} data={data} />);
    expect(screen.queryByLabelText('Motor targets')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chart settings' }));
    fireEvent.click(screen.getByLabelText('Motor targets'));
    expect((screen.getByLabelText('Motor source') as HTMLSelectElement).value).toContain('HAMMER_MOTOR_SETPOINT/7/2');
    expect((screen.getByRole('slider') as HTMLInputElement).max).toBe('2');
    expect(screen.getByText('M1 25.0%')).toBeTruthy();
    fireEvent.change(screen.getByRole('slider'), { target: { value: '1.5' } });
    expect(scene.setTime).toHaveBeenLastCalledWith(1.5, false, 1.5);
    expect(screen.queryByText('Choose a position reference, an attitude reference, or both.')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByLabelText('Motor targets')).toBeNull();
    expect(screen.getByText('M1 25.0%')).toBeTruthy();
  });
  it('keeps a single scene alive through StrictMode effect replay and restores its saved cursor', () => {
    const view = render(<StrictMode><Harness /></StrictMode>);
    expect(scene.created.mock.calls.length - scene.dispose.mock.calls.length).toBe(1);
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('3.25');
    fireEvent.change(screen.getByRole('slider'), { target: { value: '4.5' } });
    expect(scene.setTime).toHaveBeenLastCalledWith(4.5, false);
    view.unmount();
    expect(scene.created.mock.calls.length).toBe(scene.dispose.mock.calls.length);
  });
  it('restores the cursor, scrubs immediately and saves on release and leaving the page', async () => {
    const save = vi.fn();
    const view = render(<Harness save={save} />);
    const slider = screen.getByRole('slider', { name: '3D playback time' }) as HTMLInputElement;
    expect(slider.value).toBe('3.25');
    fireEvent.change(slider, { target: { value: '7.125' } });
    expect(scene.setTime).toHaveBeenLastCalledWith(7.125, false);
    expect(save).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ spatial: expect.objectContaining({ timeSeconds: 7.125 }) }));
    fireEvent.change(slider, { target: { value: '8' } });
    view.rerender(<Harness save={save} show={false} />);
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ spatial: expect.objectContaining({ timeSeconds: 8 }) }));
    expect(scene.dispose).toHaveBeenCalledOnce();
  });
  it('configures position-only, attitude-only and combined references independently inside settings', async () => {
    const save = vi.fn();
    render(<Harness initialConfig={{ ...initial, spatial: defaultSpatialConfig(false) }} save={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chart settings' }));
    fireEvent.change(screen.getByLabelText('Position'), { target: { value: 'position' } });
    expect((screen.getByLabelText('X field') as HTMLSelectElement).value).toBe('x');
    fireEvent.change(screen.getByLabelText('Attitude'), { target: { value: 'attitude' } });
    expect((screen.getByLabelText('Yaw field') as HTMLSelectElement).value).toBe('yaw');
    expect((screen.getByLabelText('Angle unit') as HTMLSelectElement).value).toBe('deg');
    fireEvent.change(screen.getByLabelText('Position'), { target: { value: '' } });
    await waitFor(() => expect(scene.setData).toHaveBeenLastCalledWith(expect.objectContaining({ position: null, attitude: expect.objectContaining({ yaw: 'yaw' }) }), expect.anything()));
    fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'quaternion' } });
    expect(screen.getByLabelText('Qw field')).toBeTruthy();
    expect(screen.queryByLabelText('Yaw field')).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('uses coordinate defaults for new references and preserves chart overrides when switching topics or formats', () => {
    useAppPreferencesStore.getState().updatePreferences({
      plot3DWorldFrame: 'enu', plot3DBodyFrame: 'flu', plot3DRotationDirection: 'world-to-body',
    });
    const otherMessages = messages.map(message => ({ ...message, messageName: `other_${message.messageName}`,
      fields: message.fields.map(field => ({ ...field, channelKey: `other.${field.channelKey}` })) }));
    const save = vi.fn();
    render(<Harness initialConfig={{ ...initial, spatial: defaultSpatialConfig(false) }}
      messageOptions={[...messages, ...otherMessages]} save={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chart settings' }));
    fireEvent.change(screen.getByLabelText('Position'), { target: { value: 'position' } });
    fireEvent.change(screen.getByLabelText('Attitude'), { target: { value: 'attitude' } });
    const references = () => save.mock.lastCall![0].spatial;
    expect(references()).toMatchObject({
      position: { frame: 'enu' }, attitude: { frame: 'enu', bodyFrame: 'flu', direction: 'world-to-body' },
    });

    // Restoring application defaults must not reinterpret data already configured in a chart.
    act(() => useAppPreferencesStore.getState().resetPreferences());
    expect((screen.getByLabelText('Position axes') as HTMLSelectElement).value).toBe('enu');
    expect((screen.getByLabelText('World axes') as HTMLSelectElement).value).toBe('enu');
    fireEvent.change(screen.getByLabelText('Position'), { target: { value: 'other_position' } });
    fireEvent.change(screen.getByLabelText('Attitude'), { target: { value: 'other_attitude' } });
    expect(references()).toMatchObject({
      position: { frame: 'enu', x: 'other.x' },
      attitude: { frame: 'enu', bodyFrame: 'flu', direction: 'world-to-body', roll: 'other.roll' },
    });
    fireEvent.change(screen.getByLabelText('Position axes'), { target: { value: 'ned' } });
    fireEvent.change(screen.getByLabelText('World axes'), { target: { value: 'ned' } });
    fireEvent.change(screen.getByLabelText('Body axes'), { target: { value: 'frd' } });
    fireEvent.change(screen.getByLabelText('Rotation'), { target: { value: 'body-to-world' } });
    act(() => useAppPreferencesStore.getState().updatePreferences({
      plot3DWorldFrame: 'enu', plot3DBodyFrame: 'flu', plot3DRotationDirection: 'world-to-body',
    }));
    fireEvent.change(screen.getByLabelText('Position'), { target: { value: 'position' } });
    fireEvent.change(screen.getByLabelText('Attitude'), { target: { value: 'attitude' } });
    fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'quaternion' } });
    expect(references()).toMatchObject({
      position: { frame: 'ned', x: 'x' },
      attitude: { frame: 'ned', bodyFrame: 'frd', direction: 'body-to-world', kind: 'quaternion' },
    });
  });
  it('pauses when hidden and reset view leaves the playback cursor unchanged', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Play 3D playback' }));
    expect(screen.getByRole('button', { name: 'Pause 3D playback' })).toBeTruthy();
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.getByRole('button', { name: 'Play 3D playback' })).toBeTruthy();
    const before = (screen.getByRole('slider') as HTMLInputElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Reset 3D view' }));
    expect(scene.resetView).toHaveBeenCalledOnce();
    expect((screen.getByRole('slider') as HTMLInputElement).value).toBe(before);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });
});
