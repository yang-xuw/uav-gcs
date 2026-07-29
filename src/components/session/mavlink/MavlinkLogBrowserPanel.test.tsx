import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '../../../store/useSessionStore';
import MavlinkLogBrowserPanel from './MavlinkLogBrowserPanel';

const bridgeMocks = vi.hoisted(() => ({
  refreshMavlinkRemoteLogs: vi.fn(),
  downloadMavlinkRemoteLog: vi.fn(),
  cancelMavlinkRemoteLogDownload: vi.fn(),
}));

const documentMocks = vi.hoisted(() => ({
  openDocumentPath: vi.fn(),
}));

vi.mock('../../../services/SessionBridge', async () => {
  const actual = await vi.importActual<typeof import('../../../services/SessionBridge')>(
    '../../../services/SessionBridge',
  );
  return {
    ...actual,
    ...bridgeMocks,
  };
});

vi.mock('../../../services/openDocument', () => ({
  openDocumentPath: documentMocks.openDocumentPath,
}));

const sessionId = 'mavlink-log-test';
const downloadedPath = '/tmp/LOG00007.hlog';

describe('MavlinkLogBrowserPanel', () => {
  beforeEach(() => {
    bridgeMocks.refreshMavlinkRemoteLogs.mockResolvedValue(undefined);
    bridgeMocks.downloadMavlinkRemoteLog.mockResolvedValue(undefined);
    bridgeMocks.cancelMavlinkRemoteLogDownload.mockResolvedValue(undefined);
    documentMocks.openDocumentPath.mockResolvedValue({
      sessionId: 'opened-log',
      name: 'LOG00007.hlog',
      kind: 'hlog',
    });
    useSessionStore.setState({
      sessionStatusById: { [sessionId]: 'connected' },
      selectedPeerBySession: { [sessionId]: null },
      remoteLogCatalogBySession: { [sessionId]: [] },
      remoteLogDownloadBySession: { [sessionId]: null },
    });
  });

  afterEach(() => {
    useSessionStore.setState({
      sessionStatusById: {},
      selectedPeerBySession: {},
      remoteLogCatalogBySession: {},
      remoteLogDownloadBySession: {},
    });
  });

  it('requests the remote catalog when the panel opens', async () => {
    render(<MavlinkLogBrowserPanel sessionId={sessionId} />);

    await waitFor(() =>
      expect(bridgeMocks.refreshMavlinkRemoteLogs).toHaveBeenCalledWith(sessionId),
    );
    expect(bridgeMocks.refreshMavlinkRemoteLogs).toHaveBeenCalledTimes(1);
  });

  it('opens a downloaded HLOG directly from its catalog row', async () => {
    useSessionStore.setState({
      remoteLogCatalogBySession: {
        [sessionId]: [{
          sessionId,
          logId: 7,
          fileName: 'LOG00007.log',
          sizeBytes: 1024,
          numLogs: 1,
          lastLogNum: 7,
          localPath: downloadedPath,
        }],
      },
    });
    render(<MavlinkLogBrowserPanel sessionId={sessionId} />);

    expect(screen.getByText('LOG00007')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    await waitFor(() =>
      expect(documentMocks.openDocumentPath).toHaveBeenCalledWith(downloadedPath),
    );
  });
});
