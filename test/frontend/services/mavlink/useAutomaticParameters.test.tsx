import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { StrictMode, useState } from 'react';
import { useAutomaticParameters } from '@src/services/mavlink/useAutomaticParameters';
import OverviewToolActions from '@src/components/session/mavlink/common/flight/OverviewToolActions';
import HammerTuningPanel from '@src/components/session/mavlink/hammer/HammerTuningPanel';
import { useSessionStore } from '@src/store/useSessionStore';
import { radioHeartbeat } from '../../fixtures/radio';
import { tuningDefinitions, tuningParameters } from '../../fixtures/tuning';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('@src/services/SessionBridge', () => ({ refreshMavlinkParams: refresh, saveParameterBatch: vi.fn(), cancelParameterBatch: vi.fn() }));
const sid = 'tuning';
function Workspace() {
  useAutomaticParameters();
  const [tuning, setTuning] = useState(false);
  return tuning ? <><button onClick={() => setTuning(false)}>Back</button><HammerTuningPanel sessionId={sid} /></>
    : <OverviewToolActions sessionId={sid} onOpenPanel={panel => setTuning(panel === 'mavlink-tuning')} />;
}
beforeEach(() => {
  refresh.mockReset();
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  store.addSession({ id: sid, name: 'Device', parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 1 } });
  refresh.mockImplementation(async () => {
    const values = tuningParameters();
    store.applyParameterDefinitions([tuningDefinitions()]); store.applyMavlinkParams(values);
    store.applyParameterActivity([{ sessionId: sid, systemId: 2, componentId: 1, protocol: 'hammer', state: 'ready', received: values.length, total: values.length, timestampMs: Date.now() }]);
  });
});

it('discovers Tuning from Overview and opens it repeatedly without visiting Parameters or downloading again', async () => {
  render(<StrictMode><Workspace /></StrictMode>);
  expect(screen.queryByRole('button', { name: 'Tuning' })).toBeNull();
  act(() => {
    const store = useSessionStore.getState();
    store.applySessionStatus({ sessionId: sid, status: 'connected' });
    store.applyDecodedMessages([radioHeartbeat(sid, true)]);
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Tuning' }));
  expect(await screen.findByLabelText('Roll Angular rate P')).toBeTruthy();
  expect(refresh).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText('Back'));
  fireEvent.click(screen.getByRole('button', { name: 'Tuning' }));
  expect(await screen.findByLabelText('Roll Angular rate P')).toBeTruthy();
  expect(refresh).toHaveBeenCalledOnce();
});
