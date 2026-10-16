import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionConfig } from '@src/models/session';
import { useSessionStore } from '@src/store/useSessionStore';
import SendComposer from '@src/components/session/SendComposer';

const bridgeMocks = vi.hoisted(() => ({
  stopSessionRepeatSend: vi.fn(() => Promise.resolve()),
}));

vi.mock('@src/services/SessionBridge', async () => {
  const actual = await vi.importActual<typeof import('@src/services/SessionBridge')>(
    '@src/services/SessionBridge',
  );
  return {
    ...actual,
    stopSessionRepeatSend: bridgeMocks.stopSessionRepeatSend,
  };
});

const config: SessionConfig = {
  id: 'repeat-session',
  name: 'Repeat Session',
  transport: { kind: 'tcp-client', host: '127.0.0.1', port: 14550 },
  parser: { id: 'raw' },
};

describe('SendComposer background repeat send', () => {
  beforeEach(() => {
    bridgeMocks.stopSessionRepeatSend.mockClear();
    useSessionStore.setState({
      sessionsById: { [config.id]: config },
      sessionOrder: [config.id],
      sessionStatusById: { [config.id]: 'connected' },
      repeatSendBySession: {
        [config.id]: {
          sessionId: config.id,
          runId: 23,
          status: 'progress',
          sentCount: 42,
          totalCount: 100,
        },
      },
    });
  });

  afterEach(() => {
    useSessionStore.setState({
      sessionsById: {},
      sessionOrder: [],
      sessionStatusById: {},
      repeatSendBySession: {},
    });
  });

  it('restores progress and can stop the backend run after remounting', () => {
    render(<SendComposer sessionId={config.id} />);

    const stopButton = screen.getByRole('button', { name: /Stop \(42 \/ 100\)/ });
    fireEvent.click(stopButton);

    expect(bridgeMocks.stopSessionRepeatSend).toHaveBeenCalledWith(config.id, 23);
  });

  it('does not stop the backend run when the Console unmounts', () => {
    const { unmount } = render(<SendComposer sessionId={config.id} />);

    unmount();

    expect(bridgeMocks.stopSessionRepeatSend).not.toHaveBeenCalled();
    expect(useSessionStore.getState().repeatSendBySession[config.id]?.runId).toBe(23);
  });
});

