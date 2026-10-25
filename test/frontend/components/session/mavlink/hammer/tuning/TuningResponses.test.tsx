import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import TuningResponses from '@src/components/session/mavlink/hammer/tuning/TuningResponses';
import type { PlotInput } from '@src/components/session/plot/runtime';
import { useSessionStore } from '@src/store/useSessionStore';
import { tuningResponseFrames } from '../../../../../fixtures/tuningResponses';
import { tuningTelemetryMessages } from '../../../../../fixtures/tuningTelemetry.generated';

const plots = vi.hoisted(() => ({ inputs: [] as PlotInput[], reset: vi.fn() }));
vi.mock('@src/components/session/plot/usePlotController', () => ({ usePlotController: (input: PlotInput) => {
  plots.inputs.push(input);
  return { wrapperRef: { current: null }, plotHostRef: { current: null }, controllerRef: { current: { resetZoom: plots.reset } }, cursorInfo: null, plotTheme: { series: ['cyan', 'orange'] } };
} }));
const sid = 'tuning', target = 'local:2/1', source = { systemId: 2, componentId: 1 };
const input = (id: string) => plots.inputs.filter(input => input.config.id === id).at(-1)!;
beforeEach(() => {
  plots.inputs.length = 0; plots.reset.mockClear();
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  useSessionStore.getState().addSession({ id: sid, name: 'Vehicle', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 1 } });
});
it('automatically pairs parsed target/feedback and keeps devices isolated in the shared plot input', async () => {
  const store = useSessionStore.getState();
  const frames = tuningResponseFrames(100000, 5);
  store.applyDecodedMessages([...frames, ...frames.map(message => ({ ...message, peerId: 'other', messageKey: `other:${message.messageKey}` }))]);
  render(<TuningResponses sessionId={sid} target={target} source={source} mode="attitude" live now={100000} generation={0} />);
  await screen.findByLabelText('Pause Attitude plotting');
  expect(input('attitude:0').fields.map(field => field.displayName)).toEqual(['Target', 'Measured']);
  expect(input('attitude:0').fields.map(field => field.channelKey)).toEqual(['$tuning/local%3A2%2F1/ATTITUDE_TARGET/attitude/0', '$tuning/local%3A2%2F1/ATTITUDE/attitude/0']);
  expect(input('rate:0').fields[0].unit).toBe('°/s');
  expect(input('attitude:0').sessionStartedAtMs).toBe(100000);
  fireEvent.click(screen.getByText('Pitch', { selector: 'button' }));
  await waitFor(() => expect(input('attitude:1')).toBeTruthy());
  expect(useSessionStore.getState().tuningConfigurationBySession[sid].targets[target].responses?.attitudeAxis).toBe(1);
});
it('keeps the paused feedback source pinned until plotting resumes and reuses reset', async () => {
  const store = useSessionStore.getState(); store.applyDecodedMessages(tuningResponseFrames(100000, 5));
  render(<TuningResponses sessionId={sid} target={target} source={source} mode="attitude" live now={100000} generation={0} />);
  fireEvent.click(await screen.findByLabelText('Pause Attitude plotting'));
  expect(input('attitude:0').config.paused).toBe(true);
  const quaternion = tuningTelemetryMessages.find(message => message.messageName === 'ATTITUDE_QUATERNION')!;
  act(() => store.applyDecodedMessages([{ ...quaternion, timestampMs: 102000 }]));
  expect(input('attitude:0').fields[1].channelKey).toContain('/ATTITUDE/');
  fireEvent.click(screen.getByLabelText('Resume Attitude plotting'));
  expect(input('attitude:0').fields[1].channelKey).toContain('/ATTITUDE_QUATERNION/');
  fireEvent.click(screen.getByLabelText('Reset Attitude view')); expect(plots.reset).toHaveBeenCalledOnce();
});
it('labels NED axes independently of controller local XYZ and renders a missing series without fabricated samples', async () => {
  const measured = tuningResponseFrames(100000, 5).filter(message => message.messageName === 'LOCAL_POSITION_NED');
  useSessionStore.getState().applyDecodedMessages(measured);
  render(<TuningResponses sessionId={sid} target={target} source={source} mode="position" live now={100000} generation={0} />);
  await screen.findByLabelText('Pause Position plotting');
  expect(screen.getByText('Down', { selector: 'button' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getAllByText('Local NED')).toHaveLength(2);
  const plot = input('position:2');
  expect(plot.sampleMap[plot.fields[0].channelKey]).toBeUndefined();
  expect(plot.sampleMap[plot.fields[1].channelKey]?.at(-1)?.value).toBeLessThan(0);
  expect(screen.getAllByText('· Waiting')).toHaveLength(2);
});
it('shows expected message names while waiting and does not create empty charts', () => {
  render(<TuningResponses sessionId={sid} target={target} source={source} mode="attitude" live now={100000} generation={0} />);
  expect(screen.getAllByText('Waiting for ATTITUDE_TARGET')).toHaveLength(2);
  expect(plots.inputs).toHaveLength(0);
});

it('resets paused view state when the connection generation, time origin or clear epoch changes', async () => {
  useSessionStore.getState().applyDecodedMessages(tuningResponseFrames(100000, 5));
  const props = { sessionId: sid, target, source, mode: 'attitude' as const, live: true, now: 100000, generation: 0 };
  const { rerender } = render(<TuningResponses {...props} />);
  fireEvent.click(await screen.findByLabelText('Pause Attitude plotting'));
  expect(input('attitude:0').config.paused).toBe(true);

  rerender(<TuningResponses {...props} generation={1} />);
  expect(input('attitude:0').config.paused).toBe(false);
  fireEvent.click(screen.getByLabelText('Pause Attitude plotting'));
  act(() => useSessionStore.setState({ sessionStartedAtMsById: { [sid]: 99000 } }));
  expect(input('attitude:0').config.paused).toBe(false);
  expect(input('attitude:0').sessionStartedAtMs).toBe(99000);

  fireEvent.click(screen.getByLabelText('Pause Attitude plotting'));
  act(() => useSessionStore.setState(state => ({ plotUiBySession: {
    ...state.plotUiBySession,
    [sid]: { ...state.plotUiBySession[sid], clearEpoch: 1 },
  } })));
  expect(input('attitude:0').config.paused).toBe(false);
});
