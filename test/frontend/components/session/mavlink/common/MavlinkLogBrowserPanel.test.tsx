import MavlinkLogBrowserPanel from '@src/components/session/mavlink/common/MavlinkLogBrowserPanel';
import ContextMenuHost from '@src/components/ui/ContextMenuHost';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridgeMocks = vi.hoisted(() => ({
  refreshMavlinkRemoteLogs: vi.fn(),
  downloadMavlinkRemoteLog: vi.fn(),
  cancelMavlinkRemoteLogDownload: vi.fn(),
  deleteMavlinkRemoteLogs: vi.fn(),
  revealDocumentLocation: vi.fn(),
}));

const documentMocks = vi.hoisted(() => ({
  openDocumentPath: vi.fn(),
}));

const confirmMocks = vi.hoisted(() => ({
  requestConfirmation: vi.fn(),
}));

vi.mock('@src/services/SessionBridge', async () => {
  const actual = await vi.importActual<typeof import('@src/services/SessionBridge')>(
    '@src/services/SessionBridge',
  );
  return {
    ...actual,
    ...bridgeMocks,
  };
});

vi.mock('@src/services/openDocument', () => ({
  openDocumentPath: documentMocks.openDocumentPath,
}));

vi.mock('@src/store/useConfirmDialogStore', () => ({
  requestConfirmation: confirmMocks.requestConfirmation,
}));

const sessionId = 'mavlink-log-test';
const downloadedPath = '/tmp/LOG00007.hlog';
const standardTarget = { generation: 0, protocol: 'standard', systemId: undefined, componentId: undefined };

describe('MavlinkLogBrowserPanel', () => {
  beforeEach(() => {
    useSessionStore.setState(useSessionStore.getInitialState(), true);
    bridgeMocks.refreshMavlinkRemoteLogs.mockResolvedValue(undefined);
    bridgeMocks.downloadMavlinkRemoteLog.mockResolvedValue(undefined);
    bridgeMocks.cancelMavlinkRemoteLogDownload.mockResolvedValue(undefined);
    bridgeMocks.deleteMavlinkRemoteLogs.mockResolvedValue(undefined);
    bridgeMocks.revealDocumentLocation.mockResolvedValue(undefined);
    confirmMocks.requestConfirmation.mockResolvedValue(true);
    documentMocks.openDocumentPath.mockResolvedValue({
      sessionId: 'opened-log',
      name: 'LOG00007.hlog',
      kind: 'hlog',
    });
    useSessionStore.setState({
      sessionStatusById: { [sessionId]: 'connected' },
      selectedPeerBySession: { [sessionId]: null },
      remoteLogCatalogBySession: { [sessionId]: [] },
      remoteLogDownloadsBySession: { [sessionId]: {} },
      remoteLogDeletesBySession: { [sessionId]: {} },
    });
  });

  afterEach(() => {
    useSessionStore.setState({
      sessionStatusById: {},
      selectedPeerBySession: {},
      remoteLogCatalogBySession: {},
      remoteLogDownloadsBySession: {},
      remoteLogDeletesBySession: {},
    });
  });

  it('requests the remote catalog when the panel opens', async () => {
    render(<MavlinkLogBrowserPanel sessionId={sessionId} />);

    await waitFor(() =>
      expect(bridgeMocks.refreshMavlinkRemoteLogs).toHaveBeenCalledWith(sessionId, undefined, standardTarget),
    );
    expect(bridgeMocks.refreshMavlinkRemoteLogs).toHaveBeenCalledTimes(1);
  });

  it('sends selected logs as one deletion batch', async () => {
    useSessionStore.setState({
      remoteLogCatalogBySession: {
        [sessionId]: [
          {
            sessionId,
            logId: 7,
            fileName: 'LOG00007.hlog',
            sizeBytes: 1024,
            numLogs: 2,
            lastLogNum: 8,
          },
          {
            sessionId,
            logId: 8,
            fileName: 'LOG00008.hlog',
            sizeBytes: 2048,
            numLogs: 2,
            lastLogNum: 8,
          },
        ],
      },
    });
    render(<MavlinkLogBrowserPanel sessionId={sessionId} />);

    fireEvent.click(screen.getByLabelText('Select log 7'));
    fireEvent.click(screen.getByLabelText('Select log 8'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete (2)' }));

    await waitFor(() =>
      expect(bridgeMocks.deleteMavlinkRemoteLogs).toHaveBeenCalledWith(
        sessionId,
        [7, 8],
        undefined,
        standardTarget,
      ),
    );
    expect(confirmMocks.requestConfirmation).toHaveBeenCalledTimes(1);
  });

  it('selects a contiguous range with shift and left click', async () => {
    useSessionStore.setState({
      remoteLogCatalogBySession: {
        [sessionId]: [11, 12, 13, 14, 15].map((logId) => ({
          sessionId,
          logId,
          fileName: `LOG${String(logId).padStart(5, '0')}.hlog`,
          sizeBytes: 1024,
          numLogs: 5,
          lastLogNum: 15,
        })),
      },
    });
    render(<MavlinkLogBrowserPanel sessionId={sessionId} />);

    fireEvent.click(screen.getByLabelText('Select log 11'));
    fireEvent.click(screen.getByLabelText('Select log 14'), { shiftKey: true });

    expect(screen.getByRole('button', { name: 'Delete (4)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete (4)' }));

    await waitFor(() =>
      expect(bridgeMocks.deleteMavlinkRemoteLogs).toHaveBeenCalledWith(
        sessionId,
        [11, 12, 13, 14],
        undefined,
        standardTarget,
      ),
    );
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
    render(<><ContextMenuHost /><MavlinkLogBrowserPanel sessionId={sessionId} /></>);

    expect(screen.getByText('LOG00007')).toBeTruthy();
    fireEvent.contextMenu(screen.getByText('LOG00007'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open file location' }));
    await waitFor(() => expect(bridgeMocks.revealDocumentLocation).toHaveBeenCalledWith(downloadedPath));
    expect(documentMocks.openDocumentPath).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Select log 7') as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));

    await waitFor(() =>
      expect(documentMocks.openDocumentPath).toHaveBeenCalledWith(downloadedPath),
    );
  });

  it('uses FTP for a confirmed Hammer device and opens uppercase HLG downloads', async () => {
    useSessionStore.setState({
      sessionGenerationById: { [sessionId]: 4 },
      hammerDevicesBySession: { [sessionId]: { 'peer:7/2': { peerId: 'peer', systemId: 7, componentId: 2, features: [] } } },
      remoteLogCatalogBySession: { [sessionId]: [{ sessionId, peerId: 'peer', systemId: 7, componentId: 2,
        logId: 1, fileName: '000010.HLG', sizeBytes: 239, numLogs: 1, lastLogNum: 0 }] },
    });
    render(<MavlinkLogBrowserPanel sessionId={sessionId} />);
    const target = { generation: 4, protocol: 'ftp', systemId: 7, componentId: 2 };
    await waitFor(() => expect(bridgeMocks.refreshMavlinkRemoteLogs).toHaveBeenCalledWith(sessionId, 'peer', target));
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(bridgeMocks.downloadMavlinkRemoteLog).toHaveBeenCalledWith(sessionId, 1, 'peer', target));
    act(() => useSessionStore.setState(state => ({ remoteLogCatalogBySession: { [sessionId]: state.remoteLogCatalogBySession[sessionId].map(entry => ({ ...entry, localPath: '/logs/000010.HLG' })) } })));
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(documentMocks.openDocumentPath).toHaveBeenCalledWith('/logs/000010.HLG'));
  });

  it('does not send deletion after the connection changes while confirmation is open', async () => {
    let confirm!: (value: boolean) => void;
    confirmMocks.requestConfirmation.mockReturnValueOnce(new Promise<boolean>(resolve => { confirm = resolve; }));
    useSessionStore.setState({ remoteLogCatalogBySession: { [sessionId]: [{ sessionId, logId: 1, fileName: 'a.hlg', sizeBytes: 239, numLogs: 1, lastLogNum: 0 }] } });
    render(<MavlinkLogBrowserPanel sessionId={sessionId} />);
    fireEvent.click(screen.getByLabelText('Select log 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete (1)' }));
    act(() => useSessionStore.setState({ sessionGenerationById: { [sessionId]: 2 } }));
    await act(async () => { confirm(true); });
    expect(bridgeMocks.deleteMavlinkRemoteLogs).not.toHaveBeenCalled();
  });
});
