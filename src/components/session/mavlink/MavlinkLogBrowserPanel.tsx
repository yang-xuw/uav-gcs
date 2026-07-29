import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  EMPTY_REMOTE_LOG_CATALOG,
  filterRemoteLogCatalogByPeer,
  filterRemoteLogDownloadByPeer,
  useSessionStore,
} from '../../../store/useSessionStore';
import {
  refreshMavlinkRemoteLogs,
  downloadMavlinkRemoteLog,
  cancelMavlinkRemoteLogDownload,
  type RemoteLogEntry,
  type RemoteLogDownloadProgress,
} from '../../../services/SessionBridge';
import { openDocumentPath } from '../../../services/openDocument';
import { showToast } from '../../../store/useToastStore';

interface Props {
  sessionId: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function localFileName(path: string): string {
  return path.split(/[/\\]/).pop() ?? path;
}

function displayLogName(pathOrName: string): string {
  return localFileName(pathOrName).replace(/\.[^.]+$/, '');
}

function isOpenableDownloadedLog(path: string): boolean {
  const lower = path.toLowerCase();
  return (
    lower.endsWith('.hlog') ||
    lower.endsWith('.partial.hlog') ||
    lower.endsWith('.ulg') ||
    lower.endsWith('.partial.ulg')
  );
}

export default function MavlinkLogBrowserPanel({ sessionId }: Props) {
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const unfilteredCatalog = useSessionStore(
    (s) => s.remoteLogCatalogBySession[sessionId] ?? EMPTY_REMOTE_LOG_CATALOG,
  );
  const unfilteredDownloadProgress = useSessionStore(
    (s) => s.remoteLogDownloadBySession[sessionId] ?? null,
  );
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const setSessionWorkspaceError = useSessionStore((s) => s.setSessionWorkspaceError);
  const catalog = useMemo(
    () => filterRemoteLogCatalogByPeer(unfilteredCatalog, selectedPeerId),
    [unfilteredCatalog, selectedPeerId],
  );
  const downloadProgress = useMemo(
    () => filterRemoteLogDownloadByPeer(unfilteredDownloadProgress, selectedPeerId),
    [unfilteredDownloadProgress, selectedPeerId],
  );

  const isLive = status === 'connected';
  const isListing = downloadProgress?.state === 'listing';
  const hasActiveDownload =
    downloadProgress?.state === 'downloading' ||
    downloadProgress?.state === 'retrying';
  const canStartDownload = isLive && !isListing && !hasActiveDownload;

  const autoRefreshRequestedRef = useRef(false);

  const handleRefresh = useCallback(async () => {
    setSessionWorkspaceError(sessionId, null);
    try {
      await refreshMavlinkRemoteLogs(sessionId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSessionWorkspaceError(sessionId, `Catalog refresh failed: ${msg}`);
    }
  }, [sessionId, setSessionWorkspaceError]);

  useEffect(() => {
    if (!isLive) {
      autoRefreshRequestedRef.current = false;
      return;
    }
    if (autoRefreshRequestedRef.current) return;

    autoRefreshRequestedRef.current = true;
    if (isListing || hasActiveDownload) return;
    void handleRefresh();
  }, [handleRefresh, hasActiveDownload, isListing, isLive]);

  const handleDownload = async (logId: number) => {
    setSessionWorkspaceError(sessionId, null);
    try {
      await downloadMavlinkRemoteLog(sessionId, logId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSessionWorkspaceError(sessionId, `Download failed: ${msg}`);
    }
  };

  const handleCancel = async () => {
    setSessionWorkspaceError(sessionId, null);
    try {
      await cancelMavlinkRemoteLogDownload(sessionId);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSessionWorkspaceError(sessionId, `Cancel failed: ${msg}`);
    }
  };

  const handleOpenDownloaded = async (logId: number, localPath: string) => {
    setSessionWorkspaceError(sessionId, null);
    const name = localFileName(localPath)
      || `LOG${String(logId).padStart(5, '0')}.hlog`;

    try {
      await openDocumentPath(localPath);
      showToast({ tone: 'success', title: 'Downloaded log opened', message: name });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('Failed to open downloaded log:', e);
      setSessionWorkspaceError(sessionId, `Failed to open downloaded log: ${msg}`);
      showToast({ tone: 'error', title: 'Could not open downloaded log', message: msg });
    }
  };

  const canOpen =
    downloadProgress?.localPath &&
    (downloadProgress.state === 'complete' ||
      downloadProgress.state === 'partial' ||
      downloadProgress.state === 'cancelled') &&
    isOpenableDownloadedLog(downloadProgress.localPath);

  return (
    <div className="flex h-full flex-col rounded-lg border border-slate-700 bg-slate-800 p-3">
      <div className="mb-3 flex shrink-0 items-center justify-between">
        <h3 className="text-slate-400 font-semibold text-xs tracking-wider">
          SD LOG BROWSER
        </h3>
        <div className="flex items-center gap-2">
          {hasActiveDownload && (
            <button
              onClick={handleCancel}
              className="px-2 py-0.5 text-[10px] bg-red-900/40 border border-red-700 rounded text-red-300 hover:bg-red-800/40 transition-colors"
            >
              Cancel
            </button>
          )}
          <button
            onClick={handleRefresh}
            disabled={!isLive || isListing || hasActiveDownload}
            title={
              !isLive
                ? 'Session not connected'
                : isListing
                  ? 'Listing in progress...'
                  : hasActiveDownload
                    ? 'Download in progress...'
                    : 'Refresh catalog'
            }
            className="px-2 py-0.5 text-[10px] bg-emerald-900/40 border border-emerald-700 rounded text-emerald-300 hover:bg-emerald-800/40 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {isListing ? 'Listing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* No target */}
      {!isLive && (
        <div className="text-[10px] text-slate-500 text-center py-4">
          Connect a live MAVLink session to browse SD logs.
        </div>
      )}

      {/* Listing */}
      {isListing && (
        <div className="text-[10px] text-amber-400 text-center py-4">
          Listing remote logs...
        </div>
      )}

      {/* Download progress */}
      {downloadProgress && downloadProgress.state !== 'idle' && downloadProgress.state !== 'listing' && (
        <DownloadProgressBar progress={downloadProgress} onOpen={handleOpenDownloaded} canOpen={!!canOpen} />
      )}

      {/* Empty catalog */}
      {isLive && !isListing && catalog.length === 0 && !hasActiveDownload && (
        <div className="text-[10px] text-slate-500 text-center py-4">
          No logs found. Click Refresh to scan.
        </div>
      )}

      {/* Log table */}
      {catalog.length > 0 && (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full text-[10px]">
            <thead>
              <tr className="text-slate-500 border-b border-slate-700">
                <th className="text-left py-1 pr-2">ID</th>
                <th className="text-left py-1 pr-2">File</th>
                <th className="text-right py-1 pr-2">Size</th>
                <th className="text-right py-1">Action</th>
              </tr>
            </thead>
            <tbody>
              {catalog.map((entry) => (
                <LogRow
                  key={entry.logId}
                  entry={entry}
                  downloadProgress={downloadProgress}
                  canDownload={canStartDownload}
                  onDownload={handleDownload}
                  onOpen={handleOpenDownloaded}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Download progress bar
// ---------------------------------------------------------------------------

function DownloadProgressBar({
  progress,
  onOpen,
  canOpen,
}: {
  progress: RemoteLogDownloadProgress;
  onOpen: (logId: number, path: string) => void;
  canOpen: boolean;
}) {
  const pct =
    progress.expectedSizeBytes > 0
      ? Math.round((progress.receivedSizeBytes / progress.expectedSizeBytes) * 100)
      : 0;

  const stateColor = (s: string): string => {
    switch (s) {
      case 'complete':
        return 'text-emerald-400';
      case 'partial':
      case 'cancelled':
        return 'text-amber-400';
      case 'retrying':
        return 'text-orange-400';
      case 'error':
        return 'text-red-400';
      default:
        return 'text-cyan-400';
    }
  };

  return (
    <div className="mb-3 bg-slate-900 rounded p-2 border border-slate-700">
      <div className="flex items-center justify-between mb-1">
        <span className={`text-[10px] font-medium uppercase ${stateColor(progress.state)}`}>
          {progress.state}
        </span>
        <span className="text-[10px] text-slate-400 tabular-nums">
          {formatSize(progress.receivedSizeBytes)} / {formatSize(progress.expectedSizeBytes)}
          {progress.state === 'retrying' && progress.missingRanges.length > 0 && (
            <span className="text-orange-400 ml-1">
              ({progress.missingRanges.length} gap{progress.missingRanges.length > 1 ? 's' : ''})
            </span>
          )}
        </span>
      </div>

      {/* Progress bar */}
      <div className="w-full h-1.5 bg-slate-700 rounded-full overflow-hidden mb-1">
        <div
          className={`h-full rounded-full transition-all duration-300 ${
            progress.state === 'complete'
              ? 'bg-emerald-500'
              : progress.state === 'error'
                ? 'bg-red-500'
                : 'bg-cyan-500'
          }`}
          style={{ width: `${pct}%` }}
        />
      </div>

      {progress.message && (
        <div className="text-[9px] text-slate-500 truncate">{progress.message}</div>
      )}

      {canOpen && progress.localPath && (
        <button
          onClick={() => onOpen(progress.logId, progress.localPath!)}
          className="mt-1 px-2 py-0.5 text-[10px] bg-emerald-900/40 border border-emerald-700 rounded text-emerald-300 hover:bg-emerald-800/40 transition-colors"
        >
          Open Downloaded Log
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Log row
// ---------------------------------------------------------------------------

function LogRow({
  entry,
  downloadProgress,
  canDownload,
  onDownload,
  onOpen,
}: {
  entry: RemoteLogEntry;
  downloadProgress: RemoteLogDownloadProgress | null;
  canDownload: boolean;
  onDownload: (logId: number) => void;
  onOpen: (logId: number, path: string) => void;
}) {
  const isThisDownload =
    downloadProgress?.logId === entry.logId &&
    (downloadProgress.state === 'downloading' ||
      downloadProgress.state === 'retrying');

  const isThisDone =
    downloadProgress?.logId === entry.logId &&
    (downloadProgress.state === 'complete' ||
      downloadProgress.state === 'partial' ||
      downloadProgress.state === 'cancelled');
  const downloadedPath =
    entry.localPath
    ?? (isThisDone ? downloadProgress?.localPath : undefined);

  return (
    <tr className="border-b border-slate-800/50 hover:bg-slate-750">
      <td className="py-1 pr-2 text-slate-400 tabular-nums">{entry.logId}</td>
      <td
        className="py-1 pr-2 text-slate-300 font-mono"
        title={downloadedPath}
      >
        {displayLogName(downloadedPath ?? entry.fileName)}
      </td>
      <td className="py-1 pr-2 text-right text-slate-500 tabular-nums">
        {formatSize(entry.sizeBytes)}
      </td>
      <td className="py-1 text-right">
        {isThisDownload ? (
          <span className="text-[10px] text-cyan-400">Downloading...</span>
        ) : downloadedPath && isOpenableDownloadedLog(downloadedPath) ? (
          <button
            onClick={() => onOpen(entry.logId, downloadedPath)}
            className="text-[10px] text-emerald-400 hover:text-emerald-300 transition-colors"
          >
            Open
          </button>
        ) : downloadedPath ? (
          <span
            className="text-[10px] text-emerald-400"
            title={downloadedPath}
          >
            Saved
          </span>
        ) : (
          <button
            onClick={() => onDownload(entry.logId)}
            disabled={!canDownload}
            className="text-[10px] text-slate-400 hover:text-cyan-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            Download
          </button>
        )}
      </td>
    </tr>
  );
}
