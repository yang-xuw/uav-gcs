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

function Harness({ show = true, initialConfig = initial, save = () => {}, messageOptions = messages }: {
  show?: boolean; initialConfig?: PlotChartConfig; save?: (config: PlotChartConfig) => void; messageOptions?: PlotMessageOption[];
}) {
  const [config, setConfig] = useState(initialConfig);
  return show && <Plot3DChart sessionId="s" config={config} messageOptions={messageOptions} sampleMap={sampleMap}
    sessionStartedAtMs={0} timelineMode="source-relative" clearEpoch={0}
    onConfigChange={next => { save(next); setConfig(next); }} onRemove={() => {}} />;
}

describe('3D chart controls', () => {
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
