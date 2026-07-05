import {
  useCallback,
  useEffect,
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
const ULG_OVERVIEW_SETTLE_MS = 150;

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

interface ResolvedPresetField {
  channelKey: string;
  messageName: string;
}

function messageCandidates(
  messageOptions: PlotMessageOption[],
  baseNames: string[],
): PlotMessageOption[] {
  const matches: PlotMessageOption[] = [];
  for (const baseName of baseNames) {
    const exact = messageOptions.find((message) => message.messageName === baseName);
    if (exact) matches.push(exact);
    matches.push(
      ...messageOptions
        .filter((message) => message.messageName.startsWith(`${baseName}#`))
        .sort((a, b) => a.messageName.localeCompare(b.messageName)),
    );
  }
  return matches;
}

function resolvePresetField(
  messageOptions: PlotMessageOption[],
  sampleMap: Record<string, ChannelSample[]>,
  baseNames: string[],
  fieldNames: string[],
): ResolvedPresetField | null {
  for (const message of messageCandidates(messageOptions, baseNames)) {
    for (const fieldName of fieldNames) {
      const field = message.fields.find((candidate) => candidate.fieldKey === fieldName);
      if (
        field
        && (sampleMap[field.channelKey] ?? []).some((sample) => Number.isFinite(sample.value))
      ) {
        return {
          channelKey: field.channelKey,
          messageName: message.messageName,
        };
      }
    }
  }
  return null;
}

function collectPresetFields(
  messageOptions: PlotMessageOption[],
  sampleMap: Record<string, ChannelSample[]>,
  baseNames: string[],
  fieldPattern: RegExp,
): ResolvedPresetField[] {
  const fields: ResolvedPresetField[] = [];
  for (const message of messageCandidates(messageOptions, baseNames)) {
    for (const field of message.fields) {
      if (
        fieldPattern.test(field.fieldKey)
        && (sampleMap[field.channelKey] ?? []).some((sample) => Number.isFinite(sample.value))
      ) {
        fields.push({
          channelKey: field.channelKey,
          messageName: message.messageName,
        });
      }
      fieldPattern.lastIndex = 0;
    }
  }
  return fields;
}

function numericFieldSuffix(field: ResolvedPresetField): number {
  const match = /\.(\d+)$/.exec(field.channelKey);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

function presetChart(
  title: string,
  fields: Array<{ field: ResolvedPresetField | null; label: string }>,
  xAxis: ResolvedPresetField | null = null,
): PlotChartConfig | null {
  const available = fields.filter(
    (item): item is { field: ResolvedPresetField; label: string } => item.field !== null,
  );
  if (available.length === 0) return null;

  const chart = defaultConfig(true);
  chart.title = title;
  chart.selectedMessageName = available[0].field.messageName;
  chart.selectedChannelKeys = available.map((item) => item.field.channelKey);
  chart.seriesLabels = Object.fromEntries(
    available.map((item) => [item.field.channelKey, item.label]),
  );
  chart.xAxisChannelKey = xAxis?.channelKey ?? '';
  return chart;
}

function buildUlgFlightOverview(
  messageOptions: PlotMessageOption[],
  sampleMap: Record<string, ChannelSample[]>,
): PlotChartConfig[] {
  const find = (messages: string[], fields: string[]) =>
    resolvePresetField(messageOptions, sampleMap, messages, fields);
  const charts: Array<PlotChartConfig | null> = [];

  const positionX = find(['vehicle_local_position'], ['x']);
  const positionY = find(['vehicle_local_position'], ['y']);
  charts.push(
    presetChart(
      'XY Flight Path',
      [{ field: positionY, label: 'Y' }],
      positionX,
    ),
  );

  charts.push(
    presetChart('Altitude', [
      {
        field: find(['vehicle_local_position'], ['altitude_m']),
        label: 'Actual',
      },
      {
        field: find(['vehicle_local_position_setpoint'], ['altitude_setpoint_m']),
        label: 'Setpoint',
      },
    ]),
  );

  charts.push(
    presetChart('Velocity', [
      { field: find(['vehicle_local_position'], ['vx']), label: 'Actual VX' },
      { field: find(['vehicle_local_position'], ['vy']), label: 'Actual VY' },
      { field: find(['vehicle_local_position'], ['vz']), label: 'Actual VZ' },
      {
        field: find(['vehicle_local_position_setpoint'], ['vx']),
        label: 'Setpoint VX',
      },
      {
        field: find(['vehicle_local_position_setpoint'], ['vy']),
        label: 'Setpoint VY',
      },
      {
        field: find(['vehicle_local_position_setpoint'], ['vz']),
        label: 'Setpoint VZ',
      },
    ]),
  );

  charts.push(
    presetChart('Roll / Pitch / Yaw', [
      { field: find(['vehicle_attitude'], ['roll_deg']), label: 'Roll' },
      { field: find(['vehicle_attitude'], ['pitch_deg']), label: 'Pitch' },
      { field: find(['vehicle_attitude'], ['yaw_deg']), label: 'Yaw' },
      {
        field: find(['vehicle_attitude_setpoint'], ['roll_setpoint_deg']),
        label: 'Roll SP',
      },
      {
        field: find(['vehicle_attitude_setpoint'], ['pitch_setpoint_deg']),
        label: 'Pitch SP',
      },
      {
        field: find(['vehicle_attitude_setpoint'], ['yaw_setpoint_deg']),
        label: 'Yaw SP',
      },
    ]),
  );

  charts.push(
    presetChart('Angular Rate', [
      {
        field: find(['vehicle_angular_velocity'], ['roll_rate_deg_s']),
        label: 'Roll',
      },
      {
        field: find(['vehicle_angular_velocity'], ['pitch_rate_deg_s']),
        label: 'Pitch',
      },
      {
        field: find(['vehicle_angular_velocity'], ['yaw_rate_deg_s']),
        label: 'Yaw',
      },
      {
        field: find(['vehicle_rates_setpoint'], ['roll_rate_setpoint_deg_s']),
        label: 'Roll SP',
      },
      {
        field: find(['vehicle_rates_setpoint'], ['pitch_rate_setpoint_deg_s']),
        label: 'Pitch SP',
      },
      {
        field: find(['vehicle_rates_setpoint'], ['yaw_rate_setpoint_deg_s']),
        label: 'Yaw SP',
      },
    ]),
  );

  const motorFields = collectPresetFields(
    messageOptions,
    sampleMap,
    ['actuator_motors'],
    /^control\.\d+$/,
  ).sort((a, b) => numericFieldSuffix(a) - numericFieldSuffix(b));
  const legacyMotorFields = motorFields.length > 0
    ? []
    : collectPresetFields(
        messageOptions,
        sampleMap,
        ['actuator_outputs'],
        /^output\.\d+$/,
      ).sort((a, b) => numericFieldSuffix(a) - numericFieldSuffix(b));
  charts.push(
    presetChart(
      'Motor Outputs',
      [...motorFields, ...legacyMotorFields].map((field, index) => ({
        field,
        label: `Motor ${index + 1}`,
      })),
    ),
  );

  const servoFields = collectPresetFields(
    messageOptions,
    sampleMap,
    ['actuator_servos'],
    /^control\.\d+$/,
  ).sort((a, b) => numericFieldSuffix(a) - numericFieldSuffix(b));
  const legacyServoFields = servoFields.length > 0
    ? []
    : collectPresetFields(
        messageOptions,
        sampleMap,
        ['actuator_outputs#1'],
        /^output\.\d+$/,
      ).sort((a, b) => numericFieldSuffix(a) - numericFieldSuffix(b));
  charts.push(
    presetChart(
      'Servo Outputs',
      [...servoFields, ...legacyServoFields].map((field, index) => ({
        field,
        label: `Servo ${index + 1}`,
      })),
    ),
  );

  const manualMessage = messageCandidates(messageOptions, ['manual_control_setpoint'])[0];
  if (manualMessage) {
    const modernManualFields = [
      { key: 'y', label: 'Roll' },
      { key: 'x', label: 'Pitch' },
      { key: 'r', label: 'Yaw' },
      { key: 'z', label: 'Throttle' },
    ];
    const legacyManualFields = [
      { key: 'roll', label: 'Roll' },
      { key: 'pitch', label: 'Pitch' },
      { key: 'yaw', label: 'Yaw' },
      { key: 'throttle', label: 'Throttle' },
    ];
    const hasModernFields = modernManualFields.some(({ key }) =>
      manualMessage.fields.some((field) => field.fieldKey === key));
    const primaryFields = hasModernFields ? modernManualFields : legacyManualFields;
    const manualFields = primaryFields
      .map(({ key, label }) => ({
        field: find(['manual_control_setpoint'], [key]),
        label,
      }));
    const auxFields = manualMessage.fields
      .filter((field) => /^aux\d+$/i.test(field.fieldKey))
      .sort((a, b) => a.fieldKey.localeCompare(b.fieldKey, undefined, { numeric: true }))
      .map((field) => ({
        field: find(['manual_control_setpoint'], [field.fieldKey]),
        label: field.fieldKey.toUpperCase(),
      }));
    charts.push(presetChart('Manual Control Setpoint', [...manualFields, ...auxFields]));
  }

  charts.push(
    presetChart('Battery Voltage', [
      { field: find(['battery_status'], ['voltage_v']), label: 'Voltage' },
    ]),
  );

  charts.push(
    presetChart('GPS Accuracy', [
      { field: find(['vehicle_gps_position'], ['eph']), label: 'Horizontal' },
      { field: find(['vehicle_gps_position'], ['epv']), label: 'Vertical' },
    ]),
  );

  const vibrationFields = collectPresetFields(
    messageOptions,
    sampleMap,
    ['vehicle_imu_status'],
    /^accel_vibration_metric$/,
  );
  charts.push(
    presetChart(
      'Vibration',
      vibrationFields.map((field, index) => ({
        field,
        label: `IMU ${index}`,
      })),
    ),
  );

  return charts.filter((chart): chart is PlotChartConfig => chart !== null);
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
  const isUlgFileSession =
    config?.transport.kind === 'file'
    && (config.transport.path.toLowerCase().endsWith('.ulg')
      || config.transport.path.toLowerCase().endsWith('.partial.ulg'));

  useEffect(() => {
    if (
      !isUlgFileSession
      || status !== 'ready'
      || plotUi.flightOverviewApplied
      || availableChannels.length === 0
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      updatePlotUi(sessionId, (current) => {
        if (current.flightOverviewApplied) return current;
        if (current.charts.length > 0) {
          return { ...current, flightOverviewApplied: true };
        }

        return {
          ...current,
          charts: buildUlgFlightOverview(messageOptions, sampleMap),
          layoutMode: 'grid',
          flightOverviewApplied: true,
        };
      });
    }, ULG_OVERVIEW_SETTLE_MS);

    return () => window.clearTimeout(timer);
  }, [
    availableChannels.length,
    isUlgFileSession,
    messageOptions,
    plotUi.flightOverviewApplied,
    sampleMap,
    sessionId,
    status,
    updatePlotUi,
  ]);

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
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-slate-800 bg-slate-900 px-3 text-xs">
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
