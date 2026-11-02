import { Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  RemoteLogDeleteProgress,
  RemoteLogDownloadProgress,
  RemoteLogEntry,
} from '../../../../models/session';
import { openDocumentContextMenu } from '../../../../services/documentContextMenu';
import { openDocumentPath } from '../../../../services/openDocument';
import {
  cancelMavlinkRemoteLogDownload,
  deleteMavlinkRemoteLogs,
  downloadMavlinkRemoteLog,
  refreshMavlinkRemoteLogs,
} from '../../../../services/SessionBridge';
import { EMPTY_REMOTE_LOG_CATALOG } from '../../../../store/session/defaults';
import {
  filterRemoteLogCatalogByPeer,
  filterRemoteLogDeleteByPeer,
  filterRemoteLogDownloadByPeer,
} from '../../../../store/session/peerFilters';
import { requestConfirmation } from '../../../../store/useConfirmDialogStore';
import { useSessionStore } from '../../../../store/useSessionStore';
import { showToast } from '../../../../store/useToastStore';
import type { RemoteLogTarget } from '../../../../services/SessionBridge';
import { useVehicleTargets } from '../useVehicleTargets';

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
    lower.endsWith('.partial.ulg') ||
    lower.endsWith('.hlg')
  );
}

export default function MavlinkLogBrowserPanel({ sessionId }: Props) {
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const unfilteredCatalog = useSessionStore(
    (s) => s.remoteLogCatalogBySession[sessionId] ?? EMPTY_REMOTE_LOG_CATALOG,
  );
  const unfilteredDownloadProgress = useSessionStore(
    (s) => s.remoteLogDownloadsBySession[sessionId] ?? null,
  );
  const unfilteredDeleteProgress = useSessionStore(
    (s) => s.remoteLogDeletesBySession[sessionId] ?? null,
  );
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const generation = useSessionStore((s) => s.sessionGenerationById[sessionId] ?? 0);
  const targets = useVehicleTargets(sessionId);
  const [selectedTargetKey, setSelectedTargetKey] = useState('');
  const source = targets.find(target => target.key === selectedTargetKey) ?? targets[0];
  const peerId = source?.peerId ?? selectedPeerId ?? undefined;
  const peer = useSessionStore(state => state.peersBySession[sessionId]?.find(entry => entry.peerId === peerId));
  const systemId = source?.systemId;
  const componentId = source?.componentId;
  const protocol = source?.family === 'hammer' ? 'ftp' : 'standard';
  const commandTarget = useMemo<RemoteLogTarget>(() => ({ generation, systemId, componentId, protocol }), [generation, systemId, componentId, protocol]);
  const matchesSource = useCallback((entry: { systemId?: number; componentId?: number }) =>
    systemId === undefined || entry.systemId === undefined || (entry.systemId === systemId && entry.componentId === componentId), [systemId, componentId]);
  const setSessionWorkspaceError = useSessionStore((s) => s.setSessionWorkspaceError);
  const catalog = useMemo(
    () => filterRemoteLogCatalogByPeer(unfilteredCatalog, peerId ?? null).filter(matchesSource),
    [unfilteredCatalog, peerId, matchesSource],
  );
  const downloadProgress = useMemo(
    () => {
      const progress = filterRemoteLogDownloadByPeer(unfilteredDownloadProgress, peerId ?? null);
      return progress && matchesSource(progress) ? progress : null;
    },
    [unfilteredDownloadProgress, peerId, matchesSource],
  );
  const deleteProgress = useMemo(
    () => {
      const progress = filterRemoteLogDeleteByPeer(unfilteredDeleteProgress, peerId ?? null);
      return progress && matchesSource(progress) ? progress : null;
    },
    [unfilteredDeleteProgress, peerId, matchesSource],
  );
  const selectionTargetKey = `${generation}:${peerId ?? ''}:${peer?.connectedAtMs ?? 0}:${systemId ?? ''}:${componentId ?? ''}:${protocol}`;
  const activeView = useRef<string | null>(null);
  useEffect(() => {
    activeView.current = selectionTargetKey;
    return () => { activeView.current = null; };
  }, [selectionTargetKey]);
  const [selection, setSelection] = useState<{
    targetKey: string;
    logIds: Set<number>;
    anchorLogId?: number;
  }>(() => ({
    targetKey: selectionTargetKey,
    logIds: new Set(),
  }));
  const selectedLogIds = selection.targetKey === selectionTargetKey
    ? selection.logIds
    : new Set<number>();
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);

  const isLive = status === 'connected' && peer?.connected !== false;
  const isListing = downloadProgress?.state === 'listing';
  const hasActiveDownload =
    downloadProgress?.state === 'downloading' ||
    downloadProgress?.state === 'retrying';
  const hasActiveDelete =
    deleteProgress?.state === 'deleting' || deleteProgress?.state === 'refreshing';
  const canStartDownload = isLive && !isListing && !hasActiveDownload && !hasActiveDelete;
  const selectedVisibleCount = catalog.filter((entry) => selectedLogIds.has(entry.logId)).length;
  const allSelected = catalog.length > 0 && selectedVisibleCount === catalog.length;
  const canDelete =
    isLive &&
    selectedVisibleCount > 0 &&
    !isListing &&
    !hasActiveDownload &&
    !hasActiveDelete &&
    !deleteSubmitting;

  const autoRefreshTargetRef = useRef<string | null>(null);

  const handleRefresh = useCallback(async () => {
    setSessionWorkspaceError(sessionId, null);
    try {
      await refreshMavlinkRemoteLogs(sessionId, peerId, commandTarget);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (activeView.current === selectionTargetKey) setSessionWorkspaceError(sessionId, `Catalog refresh failed: ${msg}`);
    }
  }, [peerId, commandTarget, sessionId, selectionTargetKey, setSessionWorkspaceError]);

  useEffect(() => {
    if (!isLive) {
      autoRefreshTargetRef.current = null;
      return;
    }
    const targetKey = selectionTargetKey;
    if (autoRefreshTargetRef.current === targetKey) return;
    if (isListing || hasActiveDownload || hasActiveDelete) return;
    autoRefreshTargetRef.current = targetKey;
    void handleRefresh();
  }, [handleRefresh, hasActiveDelete, hasActiveDownload, isListing, isLive, selectionTargetKey]);

  const handleDownload = async (logId: number) => {
    setSessionWorkspaceError(sessionId, null);
    try {
      await downloadMavlinkRemoteLog(sessionId, logId, peerId, commandTarget);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (activeView.current === selectionTargetKey) setSessionWorkspaceError(sessionId, `Download failed: ${msg}`);
    }
  };

  const handleCancel = async () => {
    setSessionWorkspaceError(sessionId, null);
    try {
      await cancelMavlinkRemoteLogDownload(sessionId, peerId, commandTarget);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (activeView.current === selectionTargetKey) setSessionWorkspaceError(sessionId, `Cancel failed: ${msg}`);
    }
  };

  const toggleSelection = (logId: number, checked: boolean, shiftKey: boolean) => {
    setSelection((current) => {
      const isSameTarget = current.targetKey === selectionTargetKey;
      const next = new Set(isSameTarget ? current.logIds : []);
      const anchorLogId = isSameTarget ? current.anchorLogId : undefined;

      if (shiftKey && anchorLogId != null) {
        const anchorIndex = catalog.findIndex((entry) => entry.logId === anchorLogId);
        const clickedIndex = catalog.findIndex((entry) => entry.logId === logId);
        if (anchorIndex >= 0 && clickedIndex >= 0) {
          const start = Math.min(anchorIndex, clickedIndex);
          const end = Math.max(anchorIndex, clickedIndex);
          for (const entry of catalog.slice(start, end + 1)) {
            if (checked) next.add(entry.logId);
            else next.delete(entry.logId);
          }
          return { targetKey: selectionTargetKey, logIds: next, anchorLogId };
        }
      }

      if (checked) next.add(logId);
      else next.delete(logId);
      return { targetKey: selectionTargetKey, logIds: next, anchorLogId: logId };
    });
  };

  const toggleAll = () => {
    setSelection({
      targetKey: selectionTargetKey,
      logIds: allSelected ? new Set() : new Set(catalog.map((entry) => entry.logId)),
      anchorLogId: undefined,
    });
  };

  const handleDeleteSelected = async () => {
    const logIds = catalog
      .filter((entry) => selectedLogIds.has(entry.logId))
      .map((entry) => entry.logId);
    if (logIds.length === 0 || !canDelete) return;

    const confirmed = await requestConfirmation({
      title: `Delete ${logIds.length} SD log${logIds.length === 1 ? '' : 's'}?`,
      message: 'This permanently removes the selected logs from the flight controller SD card.',
      confirmLabel: 'Delete Logs',
      tone: 'danger',
    });
    if (!confirmed || activeView.current !== selectionTargetKey
      || useSessionStore.getState().sessionStatusById[sessionId] !== 'connected') return;

    setSessionWorkspaceError(sessionId, null);
    setDeleteSubmitting(true);
    try {
      await deleteMavlinkRemoteLogs(sessionId, logIds, peerId, commandTarget);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (activeView.current === selectionTargetKey) setSessionWorkspaceError(sessionId, `Delete failed: ${message}`);
    } finally {
      setDeleteSubmitting(false);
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
      <div className="mb-3 flex shrink-0 flex-wrap gap-2 items-center justify-between">
        <h3 className="text-slate-400 font-semibold text-xs tracking-wider">
          SD LOG BROWSER
        </h3>
        {targets.length > 1 && (
          <select aria-label="Log device" value={source?.key} onChange={event => setSelectedTargetKey(event.target.value)}
            disabled={isListing || hasActiveDownload || hasActiveDelete || deleteSubmitting}
            className="min-w-0 max-w-full rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs text-slate-300">
            {targets.map(target => <option key={target.key} value={target.key}>{target.label}</option>)}
          </select>
        )}
        <div className="flex items-center gap-2">
          <button
            onClick={() => void handleDeleteSelected()}
            disabled={!canDelete}
            title={selectedVisibleCount > 0 ? 'Delete selected logs' : 'Select logs to delete'}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-red-900/40 border border-red-700 rounded text-red-300 hover:bg-red-800/40 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <Trash2 size={11} />
            {deleteSubmitting ? 'Starting...' : `Delete${selectedVisibleCount ? ` (${selectedVisibleCount})` : ''}`}
          </button>
          {hasActiveDownload && (
            <button
              onClick={handleCancel}
              className="px-2 py-0.5 text-xs bg-red-900/40 border border-red-700 rounded text-red-300 hover:bg-red-800/40 transition-colors"
            >
              Cancel
            </button>
          )}
          <button
            onClick={handleRefresh}
            disabled={!isLive || isListing || hasActiveDownload || hasActiveDelete}
            title={
              !isLive
                ? 'Session not connected'
                : isListing
                  ? 'Listing in progress...'
                  : hasActiveDownload
                    ? 'Download in progress...'
                    : hasActiveDelete
                      ? 'Deletion in progress...'
                      : 'Refresh catalog'
            }
            className="px-2 py-0.5 text-xs bg-emerald-900/40 border border-emerald-700 rounded text-emerald-300 hover:bg-emerald-800/40 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {isListing ? 'Listing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* No target */}
      {!isLive && (
        <div className="text-xs text-slate-500 text-center py-4">
          Connect a live MAVLink session to browse SD logs.
        </div>
      )}

      {/* Listing */}
      {isListing && (
        <div className="text-xs text-amber-400 text-center py-4">
          Listing remote logs...
        </div>
      )}

      {/* Download progress */}
      {downloadProgress && downloadProgress.state !== 'idle' && downloadProgress.state !== 'listing' && (
        <DownloadProgressBar progress={downloadProgress} onOpen={handleOpenDownloaded} canOpen={!!canOpen} />
      )}

      {deleteProgress && (
        <DeleteProgressBar progress={deleteProgress} />
      )}

      {/* Empty catalog */}
      {isLive && !isListing && catalog.length === 0 && !hasActiveDownload && (
        <div className="text-xs text-slate-500 text-center py-4">
          No logs found. Click Refresh to scan.
        </div>
      )}

      {/* Log table */}
      {catalog.length > 0 && (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-slate-500 border-b border-slate-700">
                <th className="w-7 py-1 pr-2 text-left">
                  <input
                    type="checkbox"
                    aria-label="Select all logs"
                    checked={allSelected}
                    onChange={toggleAll}
                    disabled={hasActiveDelete}
                    className="accent-red-500"
                  />
                </th>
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
                  selected={selectedLogIds.has(entry.logId)}
                  selectionDisabled={hasActiveDelete}
                  canDownload={canStartDownload}
                  onToggleSelection={toggleSelection}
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
    <div className="mb-3 bg-slate-900 rounded p-2 border border-slate-700"
      onContextMenu={progress.localPath ? event => openDocumentContextMenu(event, progress.localPath!) : undefined}>
      <div className="flex items-center justify-between mb-1">
        <span className={`text-xs font-medium uppercase ${stateColor(progress.state)}`}>
          {progress.state}
        </span>
        <span className="text-xs text-slate-400 tabular-nums">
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
          className={`h-full rounded-full transition-all duration-300 ${progress.state === 'complete'
            ? 'bg-emerald-500'
            : progress.state === 'error'
              ? 'bg-red-500'
              : 'bg-cyan-500'
            }`}
          style={{ width: `${pct}%` }}
        />
      </div>

      {progress.message && (
        <div className="text-2xs text-slate-500 truncate">{progress.message}</div>
      )}

      {canOpen && progress.localPath && (
        <button
          onClick={() => onOpen(progress.logId, progress.localPath!)}
          className="mt-1 px-2 py-0.5 text-xs bg-emerald-900/40 border border-emerald-700 rounded text-emerald-300 hover:bg-emerald-800/40 transition-colors"
        >
          Open Downloaded Log
        </button>
      )}
    </div>
  );
}

function DeleteProgressBar({ progress }: { progress: RemoteLogDeleteProgress; }) {
  const pct = progress.totalCount > 0
    ? Math.round((progress.completedCount / progress.totalCount) * 100)
    : 0;
  const isFailure = progress.state === 'partial' || progress.state === 'error';
  const color = isFailure
    ? 'text-red-400'
    : progress.state === 'complete'
      ? 'text-emerald-400'
      : 'text-amber-400';

  return (
    <div className="mb-3 rounded border border-slate-700 bg-slate-900 p-2">
      <div className="mb-1 flex items-center justify-between text-xs">
        <span className={`font-medium uppercase ${color}`}>{progress.state}</span>
        <span className="tabular-nums text-slate-400">
          {progress.completedCount} / {progress.totalCount}
        </span>
      </div>
      <div className="mb-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-700">
        <div
          className={`h-full rounded-full transition-all duration-300 ${isFailure
            ? 'bg-red-500'
            : progress.state === 'complete'
              ? 'bg-emerald-500'
              : 'bg-amber-500'
            }`}
          style={{ width: `${pct}%` }}
        />
      </div>
      {progress.message && (
        <div className="text-2xs text-slate-500">{progress.message}</div>
      )}
      {progress.failures.length > 0 && (
        <div className="mt-1 max-h-16 overflow-auto text-2xs text-red-400">
          {progress.failures.map((failure) => (
            <div key={failure.logId} title={failure.message}>
              LOG{String(failure.logId).padStart(5, '0')}: {failure.message}
            </div>
          ))}
        </div>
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
  selected,
  selectionDisabled,
  canDownload,
  onToggleSelection,
  onDownload,
  onOpen,
}: {
  entry: RemoteLogEntry;
  downloadProgress: RemoteLogDownloadProgress | null;
  selected: boolean;
  selectionDisabled: boolean;
  canDownload: boolean;
  onToggleSelection: (logId: number, checked: boolean, shiftKey: boolean) => void;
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
    <tr
      onContextMenu={downloadedPath ? event => openDocumentContextMenu(event, downloadedPath) : undefined}
      className="border-b border-slate-800/50 hover:bg-slate-750"
    >
      <td className="py-1 pr-2">
        <input
          type="checkbox"
          aria-label={`Select log ${entry.logId}`}
          checked={selected}
          onChange={(event) => onToggleSelection(
            entry.logId,
            event.target.checked,
            (event.nativeEvent as MouseEvent).shiftKey,
          )}
          disabled={selectionDisabled}
          className="accent-red-500"
        />
      </td>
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
          <span className="text-xs text-cyan-400">Downloading...</span>
        ) : downloadedPath && isOpenableDownloadedLog(downloadedPath) ? (
          <button
            onClick={() => onOpen(entry.logId, downloadedPath)}
            className="text-xs text-emerald-400 hover:text-emerald-300 transition-colors"
          >
            Open
          </button>
        ) : downloadedPath ? (
          <span
            className="text-xs text-emerald-400"
            title={downloadedPath}
          >
            Saved
          </span>
        ) : (
          <button
            onClick={() => onDownload(entry.logId)}
            disabled={!canDownload}
            className="text-xs text-slate-400 hover:text-cyan-400 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            Download
          </button>
        )}
      </td>
    </tr>
  );
}
