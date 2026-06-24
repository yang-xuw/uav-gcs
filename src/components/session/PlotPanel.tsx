import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Grid2X2, Plus, Rows3 } from 'lucide-react';
import {
  DEFAULT_MAX_SAMPLES_PER_CHANNEL,
  EMPTY_CHANNEL_DESCRIPTORS,
  EMPTY_CHANNEL_SAMPLES,
  EMPTY_PLOT_PANEL_UI_STATE,
  filterChannelDescriptorsByPeer,
  filterChannelSamplesByPeer,
  useSessionStore,
  type PlotLayoutMode,
} from '../../store/useSessionStore';
import PlotChartPanel, {
  type PlotChartConfig,
  type PlotMessageOption,
} from './PlotChartPanel';
import type { ChannelDescriptor, ChannelSample } from '../../services/SessionBridge';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MIN_TWO_COLUMN_WIDTH = 860;
const COLUMN_GAP_PX = 8;
const MIN_COLUMN_PERCENT = 30;
const MAX_COLUMN_PERCENT = 70;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function makeId() {
  return `pc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function defaultConfig(paused = false): PlotChartConfig {
  return {
    id: makeId(),
    selectedMessageName: '',
    selectedChannelKeys: [],
    xAxisChannelKey: '',
    height: 240,
    paused,
    dragMode: 'pan',
    yMode: 'auto',
    fixedYRange: null,
    decimalPlaces: 3,
    hiddenChannelKeys: [],
    viewState: {
      x: null,
      y: null,
      xManuallyAdjusted: false,
    },
  };
}

function inferMessageAndField(channelKey: string): { messageName: string; fieldKey: string } {
  const parts = channelKey.split('.');
  if (parts.length >= 2) {
    return {
      messageName: parts.slice(0, -1).join('.'),
      fieldKey: parts[parts.length - 1],
    };
  }
  return {
    messageName: 'default',
    fieldKey: channelKey,
  };
}

/** Build available channel list from descriptors + fallback from sample keys. */
function buildAvailableChannels(
  descriptors: ChannelDescriptor[],
  sampleMap: Record<string, ChannelSample[]>,
): ChannelDescriptor[] {
  const byKey = new Map<string, ChannelDescriptor>();
  for (const d of descriptors) {
    byKey.set(d.channelKey, d);
  }
  for (const key of Object.keys(sampleMap)) {
    if (!byKey.has(key)) {
      byKey.set(key, {
        sessionId: '',
        channelKey: key,
        displayName: key,
        unit: undefined,
        sourceMessageName: undefined,
        sourceFieldKey: undefined,
        tags: undefined,
      });
    }
  }
  return [...byKey.values()];
}

function buildMessageOptions(
  descriptors: ChannelDescriptor[],
  sampleMap: Record<string, ChannelSample[]>,
): PlotMessageOption[] {
  const channels = buildAvailableChannels(descriptors, sampleMap);
  const byMessage = new Map<string, PlotMessageOption>();

  for (const channel of channels) {
    const inferred = inferMessageAndField(channel.channelKey);
    const messageName = channel.sourceMessageName ?? inferred.messageName;
    const fieldKey = channel.sourceFieldKey ?? inferred.fieldKey;

    let message = byMessage.get(messageName);
    if (!message) {
      message = {
        messageName,
        displayName: messageName,
        fields: [],
      };
      byMessage.set(messageName, message);
    }

    if (!message.fields.some((field) => field.channelKey === channel.channelKey)) {
      message.fields.push({
        channelKey: channel.channelKey,
        fieldKey,
        displayName: fieldKey,
        unit: channel.unit,
      });
    }
  }

  return [...byMessage.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface Props {
  sessionId: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function PlotPanel({ sessionId }: Props) {
  const caps = useSessionStore((s) => {
    const parserId = s.sessionsById[sessionId]?.parser.id;
    if (!parserId) return null;
    return s.parserDescriptors.find((descriptor) => descriptor.id === parserId)?.capabilities ?? null;
  });
  const status = useSessionStore((s) => s.sessionStatusById[sessionId] ?? 'idle');
  const descriptors = useSessionStore(
    (s) => s.channelDescriptorsBySession[sessionId] ?? EMPTY_CHANNEL_DESCRIPTORS,
  );
  const unfilteredSampleMap = useSessionStore(
    (s) => s.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES,
  );
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const startedAt = useSessionStore((s) => s.sessionStartedAtMsById[sessionId] ?? 0);
  const clearChannelSamples = useSessionStore((s) => s.clearChannelSamples);
  const maxDataPoints = useSessionStore(
    (s) => s.channelSampleLimitBySession[sessionId] ?? DEFAULT_MAX_SAMPLES_PER_CHANNEL,
  );
  const setChannelSampleLimit = useSessionStore((s) => s.setChannelSampleLimit);
  const config = useSessionStore((s) => s.sessionsById[sessionId]);
  const plotUi = useSessionStore(
    (s) => s.plotUiBySession[sessionId] ?? EMPTY_PLOT_PANEL_UI_STATE,
  );
  const updatePlotUi = useSessionStore((s) => s.updatePlotUi);

  const isReadOnlySession = config?.transport.kind === 'file';
  const timelineMode =
    isReadOnlySession ? 'source-relative' : 'runtime-relative';

  const { charts, clearEpoch, layoutMode, columnSplitPercent } = plotUi;
  const [contentWidth, setContentWidth] = useState(0);
  const [isResizingColumns, setIsResizingColumns] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const filteredDescriptors = useMemo(
    () => filterChannelDescriptorsByPeer(descriptors, selectedPeerId),
    [descriptors, selectedPeerId],
  );
  const sampleMap = useMemo(
    () => filterChannelSamplesByPeer(unfilteredSampleMap, selectedPeerId),
    [unfilteredSampleMap, selectedPeerId],
  );
  const availableChannels = useMemo(
    () => buildAvailableChannels(filteredDescriptors, sampleMap),
    [filteredDescriptors, sampleMap],
  );
  const messageOptions = useMemo(
    () => buildMessageOptions(filteredDescriptors, sampleMap),
    [filteredDescriptors, sampleMap],
  );
  const unsupported = caps === null || !caps.numericChannels;
  const isLive = status === 'connected' || status === 'ready';
  const hasChartContent = charts.length > 0 && availableChannels.length > 0 && !unsupported;
  const showTwoColumns = layoutMode === 'grid' && contentWidth >= MIN_TWO_COLUMN_WIDTH;

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      setContentWidth(0);
      return;
    }

    const updateWidth = () => setContentWidth(container.clientWidth);
    updateWidth();

    const observer = new ResizeObserver(updateWidth);
    observer.observe(container);
    return () => observer.disconnect();
  }, [hasChartContent]);

  const handleAddChart = useCallback(() => {
    updatePlotUi(sessionId, (current) => ({
      ...current,
      charts: [...current.charts, defaultConfig(Boolean(isReadOnlySession))],
    }));
  }, [sessionId, updatePlotUi, isReadOnlySession]);

  const handleConfigChange = useCallback((id: string, next: PlotChartConfig) => {
    updatePlotUi(sessionId, (current) => ({
      ...current,
      charts: current.charts.map((chart) => (chart.id === id ? next : chart)),
    }));
  }, [sessionId, updatePlotUi]);

  const handleRemove = useCallback((id: string) => {
    updatePlotUi(sessionId, (current) => ({
      ...current,
      charts: current.charts.filter((chart) => chart.id !== id),
    }));
  }, [sessionId, updatePlotUi]);

  const handleClear = useCallback(() => {
    clearChannelSamples(sessionId, selectedPeerId);
    updatePlotUi(sessionId, (current) => ({
      ...current,
      clearEpoch: current.clearEpoch + 1,
    }));
  }, [sessionId, selectedPeerId, clearChannelSamples, updatePlotUi]);

  const setLayoutMode = useCallback((mode: PlotLayoutMode) => {
    updatePlotUi(sessionId, (current) => {
      if (mode === current.layoutMode) return current;
      return {
        ...current,
        layoutMode: mode,
      };
    });
  }, [sessionId, updatePlotUi]);

  const setColumnSplitPercent = useCallback((percent: number) => {
    updatePlotUi(sessionId, (current) => {
      const nextPercent = clamp(percent, MIN_COLUMN_PERCENT, MAX_COLUMN_PERCENT);
      if (nextPercent === current.columnSplitPercent) return current;
      return {
        ...current,
        columnSplitPercent: nextPercent,
      };
    });
  }, [sessionId, updatePlotUi]);

  const updateColumnSplit = useCallback((clientX: number) => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const availableWidth = rect.width - COLUMN_GAP_PX;
    if (availableWidth <= 0) return;

    const leftColumnWidth = clientX - rect.left - COLUMN_GAP_PX / 2;
    const percent = (leftColumnWidth / availableWidth) * 100;
    setColumnSplitPercent(percent);
  }, [setColumnSplitPercent]);

  const handleDividerPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      setIsResizingColumns(true);
      updateColumnSplit(event.clientX);
    },
    [updateColumnSplit],
  );

  const handleDividerPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      updateColumnSplit(event.clientX);
    },
    [updateColumnSplit],
  );

  const handleDividerPointerEnd = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      setIsResizingColumns(false);
    },
    [],
  );

  const handleDividerKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? -2 : 2;
    setColumnSplitPercent(columnSplitPercent + direction);
  }, [columnSplitPercent, setColumnSplitPercent]);

  // --- Render ---

  const renderContent = () => {
    if (unsupported) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          This parser does not expose numeric channels.
        </div>
      );
    }

    if (!isLive && availableChannels.length === 0) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          Connect to observe numeric channels.
        </div>
      );
    }

    if (isLive && availableChannels.length === 0) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          No numeric channels observed yet.
        </div>
      );
    }

    if (charts.length === 0) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-slate-600">
          Create a chart and select channels to plot.
        </div>
      );
    }

    const renderChart = (cfg: PlotChartConfig) => (
      <PlotChartPanel
        key={cfg.id}
        config={cfg}
        messageOptions={messageOptions}
        sampleMap={sampleMap}
        maxDataPoints={maxDataPoints}
        sessionStartedAtMs={startedAt}
        onConfigChange={(next) => handleConfigChange(cfg.id, next)}
        onRemove={() => handleRemove(cfg.id)}
        onMaxDataPointsChange={(maxSamples) => setChannelSampleLimit(sessionId, maxSamples)}
        timelineMode={timelineMode}
        clearEpoch={clearEpoch}
      />
    );

    const leftCharts = showTwoColumns
      ? charts.filter((_, index) => index % 2 === 0)
      : charts;
    const rightCharts = showTwoColumns
      ? charts.filter((_, index) => index % 2 === 1)
      : [];

    return (
      <div
        ref={scrollContainerRef}
        data-plot-scroll-container
        className="plot-scrollbar flex-1 overflow-y-scroll [scrollbar-gutter:stable]"
      >
        {showTwoColumns ? (
          <div className="flex items-stretch">
            <div
              className="min-w-0 basis-0"
              style={{ flexGrow: columnSplitPercent }}
            >
              {leftCharts.map(renderChart)}
            </div>

            <div
              role="separator"
              aria-label="Resize plot columns"
              aria-orientation="vertical"
              aria-valuemin={MIN_COLUMN_PERCENT}
              aria-valuemax={MAX_COLUMN_PERCENT}
              aria-valuenow={Math.round(columnSplitPercent)}
              tabIndex={0}
              onPointerDown={handleDividerPointerDown}
              onPointerMove={handleDividerPointerMove}
              onPointerUp={handleDividerPointerEnd}
              onPointerCancel={handleDividerPointerEnd}
              onDoubleClick={() => setColumnSplitPercent(50)}
              onKeyDown={handleDividerKeyDown}
              className="group relative z-30 w-2 shrink-0 cursor-col-resize touch-none outline-none"
              title="Drag to resize columns; double-click to reset"
            >
              <div
                className={`mx-auto h-full w-px transition-colors ${
                  isResizingColumns
                    ? 'bg-emerald-400'
                    : 'bg-slate-700 group-hover:bg-emerald-500 group-focus-visible:bg-emerald-400'
                }`}
              />
            </div>

            <div
              className="min-w-0 basis-0"
              style={{ flexGrow: 100 - columnSplitPercent }}
            >
              {rightCharts.map(renderChart)}
            </div>
          </div>
        ) : (
          <div>{leftCharts.map(renderChart)}</div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full bg-slate-950">
      {/* Toolbar */}
      <div className="flex items-center gap-3 px-3 py-1.5 bg-slate-900 border-b border-slate-800 text-xs">
        <button
          onClick={handleClear}
          className="px-2 py-0.5 text-[10px] text-slate-500 hover:text-red-400 transition-colors"
        >
          Clear Data
        </button>

        <span className="text-slate-500 tabular-nums">
          {messageOptions.length} messages / {availableChannels.length} channels / {charts.length} charts
        </span>

        <div className="flex-1" />

        <div className="flex h-6 items-center overflow-hidden rounded border border-slate-700 bg-slate-950">
          <button
            type="button"
            onClick={() => setLayoutMode('list')}
            className={`flex h-full w-7 items-center justify-center transition-colors ${
              layoutMode === 'list'
                ? 'bg-slate-700 text-slate-200'
                : 'text-slate-500 hover:text-slate-300'
            }`}
            title="Single-column view"
            aria-label="Single-column view"
            aria-pressed={layoutMode === 'list'}
          >
            <Rows3 size={13} />
          </button>
          <button
            type="button"
            onClick={() => setLayoutMode('grid')}
            className={`flex h-full w-7 items-center justify-center border-l border-slate-700 transition-colors ${
              layoutMode === 'grid'
                ? 'bg-slate-700 text-slate-200'
                : 'text-slate-500 hover:text-slate-300'
            }`}
            title="Two-column view"
            aria-label="Two-column view"
            aria-pressed={layoutMode === 'grid'}
          >
            <Grid2X2 size={13} />
          </button>
        </div>

        <button
          onClick={handleAddChart}
          disabled={unsupported}
          className="flex items-center gap-1 px-2 py-0.5 text-[10px] bg-emerald-800 hover:bg-emerald-700 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-200 rounded transition-colors"
        >
          <Plus size={12} /> Add Chart
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-hidden flex flex-col">{renderContent()}</div>
    </div>
  );
}
