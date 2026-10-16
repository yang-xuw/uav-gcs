import { normalizeChannelSampleLimit } from '../../models/bufferLimits';
import { X } from 'lucide-react';
import { useMemo, useState } from 'react';
import 'uplot/dist/uPlot.min.css';
import type { ChannelSampleMap } from '../../data/ChannelSampleBuffer';
import type { PlotChartConfig, PlotFieldOption, PlotMessageOption, TimelineMode } from '../../models/plot';

import { EMPTY_HIDDEN_CHANNEL_KEYS, EMPTY_PLOT_VIEW_STATE, OVERLAY_GAP, Y_AXIS_SIZE } from './plot/constants';
import { normalizeDecimalPlaces } from './plot/format';
import PlotChartToolbar from './plot/PlotChartToolbar';
import PlotTooltip from './plot/PlotTooltip';
import { useChartResize } from './plot/useChartResize';
import { usePlotController } from './plot/usePlotController';

interface Props {
  sessionId: string;
  config: PlotChartConfig;
  messageOptions: PlotMessageOption[];
  sampleMap: ChannelSampleMap;
  maxDataPoints: number;
  sessionStartedAtMs: number;
  timelineMode: TimelineMode;
  indexedSource: boolean;
  onConfigChange: (next: PlotChartConfig) => void;
  onRemove: () => void;
  onMaxDataPointsChange: (maxSamples: number) => void;
  clearEpoch: number;
}

export default function PlotChartPanel({
  sessionId,
  config,
  messageOptions,
  sampleMap,
  maxDataPoints: configuredMaxDataPoints,
  sessionStartedAtMs,
  timelineMode,
  indexedSource,
  onConfigChange,
  onRemove,
  onMaxDataPointsChange,
  clearEpoch,
}: Props) {
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const xAxisChannelKey = config.xAxisChannelKey ?? '';
  const indexedTimeMode = indexedSource && !xAxisChannelKey;
  const decimalPlaces = normalizeDecimalPlaces(config.decimalPlaces);
  const maxDataPoints = normalizeChannelSampleLimit(configuredMaxDataPoints);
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
  const runtimeConfig = useMemo(() => ({ ...config, decimalPlaces, hiddenChannelKeys }), [config, decimalPlaces, hiddenChannelKeys]);
  const { wrapperRef, plotHostRef, controllerRef, cursorInfo, indexed, plotTheme } = usePlotController({
    sessionId, config: runtimeConfig, fields: selectedFieldOptions,
    sampleMap, maxDataPoints, sessionStartedAtMs, timelineMode, indexedSource, clearEpoch,
  }, onConfigChange);
  const { response: indexedQueryResponse, loading: indexedQueryLoading, error: indexedQueryError } = indexed;
  const indexedSeriesByKey = useMemo(
    () => new Map(indexedQueryResponse?.series.map((series) => [series.channelKey, series]) ?? []),
    [indexedQueryResponse],
  );
  const hasSamples = indexedTimeMode
    ? selectedFieldOptions.some(
      (field) => (indexedSeriesByKey.get(field.channelKey)?.returnedSampleCount ?? 0) > 0,
    )
    : selectedFieldOptions.some(
      (field) => (sampleMap[field.channelKey]?.length ?? 0) > 0,
    );
  const retainedSampleCounts = selectedFieldOptions.map((field) =>
    Math.min(sampleMap[field.channelKey]?.length ?? 0, maxDataPoints),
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
  const indexedCountLabel = (key: 'returnedSampleCount' | 'visibleSampleCount' | 'totalSampleCount') => {
    const counts = selectedFieldOptions.map(
      (field) => indexedSeriesByKey.get(field.channelKey)?.[key] ?? 0,
    );
    if (counts.length === 0) return '0';
    const minimum = Math.min(...counts);
    const maximum = Math.max(...counts);
    return minimum === maximum
      ? maximum.toLocaleString()
      : `${minimum.toLocaleString()}-${maximum.toLocaleString()}`;
  };
  const indexedSampleCountTitle = selectedFieldOptions.length > 0
    ? selectedFieldOptions
      .map((field) => {
        const series = indexedSeriesByKey.get(field.channelKey);
        if (!series) return `${field.displayName}: waiting`;
        const mode = series.exact ? 'exact' : 'Min/Max';
        return `${field.displayName}: ${series.returnedSampleCount.toLocaleString()} rendered / ${series.visibleSampleCount.toLocaleString()} visible / ${series.totalSampleCount.toLocaleString()} total (${mode})`;
      })
      .join('\n')
    : 'No fields selected';

  const togglePause = () => {
    if (!indexedSource) onConfigChange({ ...config, paused: !config.paused });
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

  const commitMaxDataPoints = (input: HTMLInputElement) => {
    const nextMaxDataPoints = normalizeChannelSampleLimit(Number(input.value));
    input.value = String(nextMaxDataPoints);
    if (nextMaxDataPoints === maxDataPoints) return;

    onMaxDataPointsChange(nextMaxDataPoints);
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
    <div className="border-b border-slate-800">
      <PlotChartToolbar
        {...{
          config,
          messageOptions,
          selectedMessage,
          selectableFields,
          xAxisChannelKey,
          xAxisField,
          selectionError,
          indexedQueryError,
          indexedTimeMode,
          indexedSampleCountTitle,
          indexedCountLabel,
          indexedQueryLoading,
          sampleCountTitle,
          sampleCountLabel,
          maxDataPoints,
          decimalPlaces,
          indexedSource,
          handleFieldStripWheel,
          toggleField,
          handleXAxisChange,
          commitMaxDataPoints,
          handleDecimalPlacesChange,
          handleResetZoom,
          toggleDragMode,
          toggleYMode,
          togglePause,
          onRemove,
        }}
        onMessageChange={handleMessageChange}
      />

      <div
        ref={wrapperRef}
        className="relative overflow-hidden bg-slate-950"
        style={{ height: config.height }}
      >
        <div ref={plotHostRef} className="uplot-dark" />

        {selectedFieldOptions.length > 0 && (
          <div
            className="absolute top-2 z-10 flex max-w-[72%] flex-wrap gap-x-3 gap-y-1 rounded bg-slate-950/80 px-2 py-1 backdrop-blur-sm"
            style={{
              left: `calc(var(--plot-y-axis-size, ${Y_AXIS_SIZE}px) + ${OVERLAY_GAP}px)`,
            }}
          >
            {selectedFieldOptions.map((field, index) => {
              const hidden = hiddenKeySet.has(field.channelKey);
              return (
                <div key={field.channelKey} className="inline-flex items-center gap-1 text-[10px] font-mono">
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
            {indexedQueryError
              ? 'Unable to read indexed source plot data.'
              : indexedTimeMode
                ? 'Loading indexed source samples for this view...'
                : 'Waiting for numeric samples from the selected fields.'}
          </div>
        )}
      </div>

      <div
        onMouseDown={handleResizeMouseDown}
        className="h-[3px] cursor-row-resize bg-slate-800 transition-colors hover:bg-emerald-600"
      />
    </div>
  );
}
