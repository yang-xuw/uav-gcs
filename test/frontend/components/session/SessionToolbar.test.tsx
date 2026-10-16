import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionConfig } from '@src/models/session';
import { useSessionStore } from '@src/store/useSessionStore';
import SessionToolbar from '@src/components/session/SessionToolbar';

const tcpServerConfig: SessionConfig = {
  id: 'tcp-server-test',
  name: 'TCP Server Test',
  transport: { kind: 'tcp-server', host: '0.0.0.0', port: 8080 },
  parser: { id: 'mavlink' },
};

describe('SessionToolbar', () => {
  afterEach(() => {
    useSessionStore.setState({
      sessionsById: {},
      sessionOrder: [],
      activeSessionId: null,
      sessionStatusById: {},
      rawFramesBySession: {},
      peersBySession: {},
      mavlinkProtocolStatsBySession: {},
      selectedPeerBySession: {},
      repeatSendBySession: {},
    });
  });

  it('renders a newly connected TCP server before any RX frames arrive', () => {
    useSessionStore.setState({
      sessionsById: { [tcpServerConfig.id]: tcpServerConfig },
      sessionOrder: [tcpServerConfig.id],
      activeSessionId: tcpServerConfig.id,
      sessionStatusById: { [tcpServerConfig.id]: 'connected' },
      rawFramesBySession: {},
      peersBySession: {},
      mavlinkProtocolStatsBySession: {},
      selectedPeerBySession: {},
    });

    render(<SessionToolbar sessionId={tcpServerConfig.id} />);

    expect(screen.getByText('TCP Server Test')).toBeTruthy();
    expect(screen.getByText(/Waiting for RX/)).toBeTruthy();
    expect(screen.getByText('All clients')).toBeTruthy();
  });

  it('offers Retry after startup failure', () => {
    useSessionStore.setState({
      sessionsById: { [tcpServerConfig.id]: tcpServerConfig },
      sessionOrder: [tcpServerConfig.id],
      activeSessionId: tcpServerConfig.id,
      sessionStatusById: { [tcpServerConfig.id]: 'error' },
    });

    render(<SessionToolbar sessionId={tcpServerConfig.id} />);

    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('does not allow reconnect while disconnect is still in progress', () => {
    useSessionStore.setState({
      sessionsById: { [tcpServerConfig.id]: tcpServerConfig },
      sessionOrder: [tcpServerConfig.id],
      activeSessionId: tcpServerConfig.id,
      sessionStatusById: { [tcpServerConfig.id]: 'disconnecting' },
    });

    render(<SessionToolbar sessionId={tcpServerConfig.id} />);

    expect(
      (screen.getByRole('button', { name: 'Disconnecting...' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('shows repeat transmission progress at the session level', () => {
    useSessionStore.setState({
      sessionsById: { [tcpServerConfig.id]: tcpServerConfig },
      sessionOrder: [tcpServerConfig.id],
      activeSessionId: tcpServerConfig.id,
      sessionStatusById: { [tcpServerConfig.id]: 'connected' },
      repeatSendBySession: {
        [tcpServerConfig.id]: {
          sessionId: tcpServerConfig.id,
          runId: 4,
          status: 'progress',
          sentCount: 12,
          totalCount: 100,
        },
      },
    });

    render(<SessionToolbar sessionId={tcpServerConfig.id} />);

    expect(screen.getByText('Sending 12 / 100')).toBeTruthy();
  });
});
