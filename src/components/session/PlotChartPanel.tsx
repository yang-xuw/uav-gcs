import { X } from 'lucide-react';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import 'uplot/dist/uPlot.min.css';
import type { ChannelSampleMap } from '../../data/ChannelSampleBuffer';
import type { PlotChartConfig, PlotFieldOption, PlotMessageOption, TimelineMode } from '../../models/plot';

import { EMPTY_HIDDEN_CHANNEL_KEYS, EMPTY_PLOT_VIEW_STATE, OVERLAY_GAP, Y_AXIS_SIZE } from './plot/constants';
import { normalizeDecimalPlaces } from './plot/format';
import PlotChartToolbar from './plot/PlotChartToolbar';
import PlotTooltip from './plot/PlotTooltip';
import { useChartResize } from './plot/useChartResize';
import { usePlotController } from './plot/usePlotController';
import { useSessionAnalysis } from './analysis/useSessionAnalysis';
import IntervalStatistics from './analysis/IntervalStatistics';

export interface PlotChartPanelProps {
  sessionId: string;
  config: PlotChartConfig;
  messageOptions: PlotMessageOption[];
  sampleMap: ChannelSampleMap;
  sessionStartedAtMs: number;
  timelineMode: TimelineMode;
  onConfigChange: (next: PlotChartConfig) => void;
  onRemove: () => void;
  clearEpoch: number;
  generation?: number;
  sourceReady?: boolean;
  onDerived?: () => void;
}

const Plot3DChart = lazy(() => import('./plot3d/Plot3DChart'));

export default function PlotChartPanel(props: PlotChartPanelProps) {
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  const dimension = props.config.dimension ?? '2d';
  const onConfigChange = (next: PlotChartConfig) => {
    const current = latest.current.sessionId === props.sessionId ? latest.current : props;
    // An unmount saves the old renderer's view, without reverting a mode switch.
    if ((current.config.dimension ?? '2d') !== dimension) {
      next = dimension === '2d' ? { ...current.config, viewState: next.viewState }
        : { ...current.config, spatial: next.spatial };
    }
    current.onConfigChange(next);
  };
  return dimension === '3d'
    ? <Suspense fallback={<div className="flex items-center justify-center text-sm text-slate-400" style={{ height: Math.max(320, props.config.height) }}>Loading 3D view…</div>}>
      <Plot3DChart key={`${props.sessionId}:3d`} {...props} onConfigChange={onConfigChange} />
    </Suspense>
    : <Plot2DChart key={`${props.sessionId}:2d`} {...props} onConfigChange={onConfigChange} />;
}

function Plot2DChart({
  sessionId,
  config,
  messageOptions,
  sampleMap,
  sessionStartedAtMs,
  timelineMode,
  onConfigChange,
  onRemove,
  clearEpoch,
  onDerived,
}: PlotChartPanelProps) {
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const { analysis, linked } = useSessionAnalysis(sessionId);
  const following = useSyncExternalStore(analysis.playback.subscribe, () => analysis.playback.getSnapshot().followLive);
  useEffect(() => {
    if (!measuring) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMeasuring(false); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [measuring]);
  const xAxisChannelKey = config.xAxisChannelKey ?? '';
  const decimalPlaces = normalizeDecimalPlaces(config.decimalPlaces);
  const fieldByKey = useMemo(() => {
    const map = new Map<string, PlotFieldOption>();
    for (const message of messageOptions) {
      for (const field of message.fields) {
        map.set(field.channelKey, field);
      }
    }
    return map;
  }, [messageOptions]);

  const selectedMessage = useMemo(
    () =>
      messageOptions.find((message) => message.messageName === config.selectedMessageName) ?? null,
    [config.selectedMessageName, messageOptions],
  );

  const selectableFields = selectedMessage?.fields ?? [];
  const xAxisField = xAxisChannelKey ? fieldByKey.get(xAxisChannelKey) ?? null : null;

  const selectedFieldOptions = useMemo(
    () =>
      config.selectedChannelKeys
        .map((key) => fieldByKey.get(key))
        .filter((field): field is PlotFieldOption => field !== undefined)
        .map((field) => ({
          ...field,
          displayName: config.seriesLabels?.[field.channelKey] ?? field.displayName,
        })) as PlotFieldOption[],
    [config.selectedChannelKeys, config.seriesLabels, fieldByKey],
  );

  const hiddenChannelKeys = config.hiddenChannelKeys ?? EMPTY_HIDDEN_CHANNEL_KEYS;
  const hiddenKeySet = useMemo(() => new Set(hiddenChannelKeys), [hiddenChannelKeys]);
  const runtimeConfig = useMemo(() => ({ ...config, paused: timelineMode === 'source-relative' || (linked ? !following : config.paused), decimalPlaces, hiddenChannelKeys }), [config, decimalPlaces, hiddenChannelKeys, timelineMode, linked, following]);
  const { wrapperRef, plotHostRef, controllerRef, cursorInfo, plotTheme } = usePlotController({
    sessionId, config: runtimeConfig, fields: selectedFieldOptions,
    sampleMap, sessionStartedAtMs, timelineMode, clearEpoch, analysis, measuring,
  }, onConfigChange, range => {
    setMeasuring(false);
    onConfigChange({ ...config, measurementRange: range });
  });
  const statisticsFields = useMemo(() => selectedFieldOptions.filter(field => !hiddenKeySet.has(field.channelKey)), [selectedFieldOptions, hiddenKeySet]);
  const startMeasurement = () => {
    if (timelineMode === 'runtime-relative') {
      if (linked) analysis.playback.pause(); else onConfigChange({ ...config, paused: true });
    }
    setMeasuring(true);
  };
  const hasSamples = selectedFieldOptions.some(field => (sampleMap[field.channelKey]?.length ?? 0) > 0);
  const retainedSampleCounts = selectedFieldOptions.map((field) =>
    sampleMap[field.channelKey]?.length ?? 0,
  );
  const minimumSampleCount = retainedSampleCounts.length > 0
    ? Math.min(...retainedSampleCounts)
    : 0;
  const maximumSampleCount = retainedSampleCounts.length > 0
    ? Math.max(...retainedSampleCounts)
    : 0;
  const sampleCountLabel = minimumSampleCount === maximumSampleCount
    ? maximumSampleCount.toLocaleString()
    : `${minimumSampleCount.toLocaleString()}-${maximumSampleCount.toLocaleString()}`;
  const sampleCountTitle = selectedFieldOptions.length > 0
    ? selectedFieldOptions
      .map((field, index) => `${field.displayName}: ${retainedSampleCounts[index].toLocaleString()}`)
      .join('\n')
    : 'No fields selected';
  const togglePause = () => {
    if (timelineMode === 'source-relative') return;
    if (linked) { if (following) analysis.playback.pause(); else analysis.playback.follow(); }
    else onConfigChange({ ...config, paused: !config.paused });
  };
  const toggleDragMode = () => onConfigChange({ ...config, dragMode: config.dragMode === 'pan' ? 'zoom' : 'pan' });
  const toggleYMode = () => controllerRef.current?.toggleYMode();
  const handleResetZoom = () => controllerRef.current?.resetZoom();
  const handleMessageChange = (messageName: string) => {
    setSelectionError(null);
    onConfigChange({
      ...config,
      selectedMessageName: messageName,
      xAxisChannelKey: '',
      viewState: {
        ...(config.viewState ?? EMPTY_PLOT_VIEW_STATE),
        x: null,
        xManuallyAdjusted: false,
      },
    });
  };

  const handleDecimalPlacesChange = (value: string) => {
    onConfigChange({
      ...config,
      decimalPlaces: normalizeDecimalPlaces(Number(value)),
    });
  };

  const handleXAxisChange = (channelKey: string) => {
    onConfigChange({
      ...config,
      xAxisChannelKey: channelKey,
      viewState: {
        ...(config.viewState ?? EMPTY_PLOT_VIEW_STATE),
        x: null,
        xManuallyAdjusted: false,
      },
    });
  };

  const toggleField = (channelKey: string) => {
    if (!selectedMessage) {
      setSelectionError('Select a message first.');
      return;
    }

    setSelectionError(null);
    const exists = config.selectedChannelKeys.includes(channelKey);
    onConfigChange({
      ...config,
      selectedChannelKeys: exists
        ? config.selectedChannelKeys.filter((key) => key !== channelKey)
        : [...config.selectedChannelKeys, channelKey],
      hiddenChannelKeys: exists
        ? hiddenChannelKeys.filter((key) => key !== channelKey)
        : hiddenChannelKeys,
    });
  };

  const removeField = (channelKey: string) => {
    onConfigChange({
      ...config,
      selectedChannelKeys: config.selectedChannelKeys.filter((key) => key !== channelKey),
      hiddenChannelKeys: hiddenChannelKeys.filter((key) => key !== channelKey),
    });
  };

  const toggleSeriesHidden = (channelKey: string) => {
    const isHidden = hiddenChannelKeys.includes(channelKey);
    onConfigChange({
      ...config,
      hiddenChannelKeys: isHidden
        ? hiddenChannelKeys.filter((key) => key !== channelKey)
        : [...hiddenChannelKeys, channelKey],
    });
  };

  const handleFieldStripWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const container = event.currentTarget;
    const rawDelta =
      Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (rawDelta === 0) return;

    event.preventDefault();
    event.stopPropagation();
    if (container.scrollWidth <= container.clientWidth) return;

    const multiplier = event.deltaMode === 1
      ? 16
      : event.deltaMode === 2
        ? container.clientWidth
        : 1;
    container.scrollBy({
      left: rawDelta * multiplier,
      behavior: 'smooth',
    });
  };

  const handleResizeMouseDown = useChartResize(wrapperRef, controllerRef, config.height,
    height => onConfigChange({ ...config, height }));
  return (
    <div data-plot-chart-id={config.id} tabIndex={-1} className="border-b border-slate-800 outline-none">
      <PlotChartToolbar
        {...{
          config: runtimeConfig,
          messageOptions,
          selectedMessage,
          selectableFields,
          xAxisChannelKey,
          xAxisField,
          selectionError,
          sampleCountTitle,
          sampleCountLabel,
          decimalPlaces,

          handleFieldStripWheel,
          toggleField,
          handleXAxisChange,
          handleDecimalPlacesChange,
          handleResetZoom,
          toggleDragMode,
          toggleYMode,
          togglePause,
          onRemove,
          onDerived,
        }}
        onMeasure={startMeasurement}
        isFile={timelineMode === 'source-relative'}
        onMessageChange={handleMessageChange}
        onDimensionChange={dimension => onConfigChange({ ...config, dimension })}
      />
      {measuring && <div role="status" className="flex items-center justify-between bg-emerald-950/30 px-3 py-1 text-xs text-emerald-400">
        Measuring interval
        <button type="button" onClick={() => setMeasuring(false)} className="rounded px-2 py-1 hover:bg-slate-800">Cancel measurement</button>
      </div>}

      <div
        ref={wrapperRef}
        className="relative overflow-hidden bg-slate-950"
        style={{ height: config.height }}
      >
        <div ref={plotHostRef} className="uplot-dark" />

        {selectedFieldOptions.length > 0 && (
          <div
            data-plot-legend
            className="absolute top-2 z-20 flex max-w-[72%] flex-wrap gap-x-3 gap-y-1 rounded bg-slate-950/80 px-2 py-1 backdrop-blur-sm"
            style={{
              left: `calc(var(--plot-y-axis-size, ${Y_AXIS_SIZE}px) + ${OVERLAY_GAP}px)`,
            }}
          >
            {selectedFieldOptions.map((field, index) => {
              const hidden = hiddenKeySet.has(field.channelKey);
              return (
                <div key={field.channelKey} className="inline-flex items-center gap-1 text-xs font-mono">
                  <button
                    type="button"
                    onClick={() => toggleSeriesHidden(field.channelKey)}
                    className={`inline-flex items-center gap-1 transition-colors ${hidden ? 'text-slate-500' : 'text-slate-300'
                      }`}
                    title={hidden ? 'Show series' : 'Hide series'}
                  >
                    <span
                      className="inline-block h-0.5 w-4 rounded"
                      style={{
                        backgroundColor:
                          plotTheme.series[index % plotTheme.series.length],
                        opacity: hidden ? 0.35 : 1,
                      }}
                    />
                    <span className={hidden ? 'line-through opacity-60' : ''}>
                      {field.displayName}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => removeField(field.channelKey)}
                    className="text-slate-500 transition-colors hover:text-red-400"
                    title="Remove field"
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <PlotTooltip cursorInfo={cursorInfo} xAxisField={xAxisField} decimalPlaces={decimalPlaces} />

        {selectedFieldOptions.length === 0 && config.selectedMessageName === '' && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-600">
            Select a message to start plotting.
          </div>
        )}

        {selectedFieldOptions.length === 0 && config.selectedMessageName !== '' && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-600">
            Select one or more fields from the chosen message.
          </div>
        )}

        {selectedFieldOptions.length > 0 && !hasSamples && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-600">
            Waiting for numeric samples from the selected fields.
          </div>
        )}
      </div>

      <div
        onMouseDown={handleResizeMouseDown}
        className="h-[3px] cursor-row-resize bg-slate-800 transition-colors hover:bg-emerald-600"
      />
      {!xAxisChannelKey && config.measurementRange && <IntervalStatistics analysis={analysis} range={config.measurementRange}
        fields={statisticsFields} samples={sampleMap} offsetMs={timelineMode === 'source-relative' ? 0 : sessionStartedAtMs}
        decimals={decimalPlaces} onMeasure={startMeasurement} onClose={() => {
          setMeasuring(false); onConfigChange({ ...config, measurementRange: null });
          if (linked) analysis.setInterval(null);
        }} />}
    </div>
  );
}
