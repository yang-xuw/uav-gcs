import { Grid2X2, Plus, Rows3 } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { DerivedChannel, PlotChartConfig, PlotLayoutMode } from '../../models/plot';
import { sessionSourceKind } from '../../models/sessionSource';
import {
  EMPTY_CHANNEL_DESCRIPTORS,
  EMPTY_CHANNEL_SAMPLES,
  EMPTY_PLOT_PANEL_UI_STATE,
} from '../../store/session/defaults';
import { filterChannelDescriptorsByPeer, filterChannelSamplesByPeer } from '../../store/session/peerFilters';
import { useSessionStore } from '../../store/useSessionStore';
import { buildAvailableChannels, buildMessageOptions } from './plot/channelOptions';
import { buildUlgFlightOverview, defaultConfig } from './plot/flightOverviewPreset';
import PlotChartPanel from './PlotChartPanel';
import PanelEmptyState from './shared/PanelEmptyState';
import { PanelToolbar, PanelToolbarSpacer } from './shared/PanelToolbar';
import SplitPane from './shared/SplitPane';
import AnalysisMenu from './analysis/AnalysisMenu';
import DerivedChannelsDialog from './analysis/DerivedChannelsDialog';
import LinkedTimeline from './analysis/LinkedTimeline';
import { derivedKey } from './analysis/derivedEngine';
import { EMPTY_DERIVED_CHANNELS, useDerivedData } from './analysis/useDerivedData';
import { useSessionAnalysis } from './analysis/useSessionAnalysis';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MIN_TWO_COLUMN_WIDTH = 860;
const MIN_COLUMN_PERCENT = 30;
const MAX_COLUMN_PERCENT = 70;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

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
  const generation = useSessionStore(s => s.sessionGenerationById[sessionId] ?? 0);
  const clearChannelSamples = useSessionStore((s) => s.clearChannelSamples);
  const config = useSessionStore((s) => s.sessionsById[sessionId]);
  const plotUi = useSessionStore(
    (s) => s.plotUiBySession[sessionId] ?? EMPTY_PLOT_PANEL_UI_STATE,
  );
  const updatePlotUi = useSessionStore((s) => s.updatePlotUi);
  const revealChartId = useSessionStore(s => s.plotRevealBySession[sessionId]);
  const revealPlotChart = useSessionStore(s => s.revealPlotChart);

  const isReadOnlySession = config?.transport.kind === 'file';
  const timelineMode =
    isReadOnlySession ? 'source-relative' : 'runtime-relative';

  const { charts, clearEpoch, layoutMode, columnSplitPercent } = plotUi;
  const [contentWidth, setContentWidth] = useState(0);
  const [derivedTarget, setDerivedTarget] = useState<string | null | undefined>(undefined);
  const { analysis, linked } = useSessionAnalysis(sessionId);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const filteredDescriptors = useMemo(
    () => filterChannelDescriptorsByPeer(descriptors, selectedPeerId),
    [descriptors, selectedPeerId],
  );
  const rawSampleMap = useMemo(
    () => filterChannelSamplesByPeer(unfilteredSampleMap, selectedPeerId),
    [unfilteredSampleMap, selectedPeerId],
  );
  const availableChannels = useMemo(
    () => buildAvailableChannels(filteredDescriptors, rawSampleMap),
    [filteredDescriptors, rawSampleMap],
  );
  const rawMessageOptions = useMemo(
    () => buildMessageOptions(filteredDescriptors, rawSampleMap),
    [filteredDescriptors, rawSampleMap],
  );
  const definitions = plotUi.derivedChannels ?? EMPTY_DERIVED_CHANNELS;
  const derived = useDerivedData(sessionId, JSON.stringify([generation, clearEpoch, selectedPeerId]),
    isReadOnlySession && status !== 'ready' ? EMPTY_DERIVED_CHANNELS : definitions, rawSampleMap);
  const sampleMap = derived.sampleMap;
  const messageOptions = useMemo(() => definitions.length ? [...rawMessageOptions, derived.message] : rawMessageOptions, [definitions.length, rawMessageOptions, derived.message]);
  const saveDerived = (definition: DerivedChannel) => updatePlotUi(sessionId, current => {
    const existing = current.derivedChannels ?? [];
    const editing = existing.some(item => item.id === definition.id);
    const derivedChannels = editing ? existing.map(item => item.id === definition.id ? definition : item) : [...existing, definition];
    if (editing) return { ...current, derivedChannels };
    const key = derivedKey(definition.id);
    const target = current.charts.find(chart => chart.id === derivedTarget && chart.dimension !== '3d')
      ?? current.charts.find(chart => chart.dimension !== '3d');
    const chart = target ?? defaultConfig(Boolean(isReadOnlySession));
    const next = { ...chart, selectedMessageName: '$derived', selectedChannelKeys: [...chart.selectedChannelKeys, key] };
    return { ...current, derivedChannels, charts: target ? current.charts.map(chart => chart.id === target.id ? next : chart) : [...current.charts, next] };
  });
  const deleteDerived = (id: string) => updatePlotUi(sessionId, current => {
    const key = derivedKey(id);
    const derivedChannels = current.derivedChannels?.filter(item => item.id !== id) ?? [];
    return { ...current, derivedChannels, charts: current.charts.map(chart => ({ ...chart,
      selectedMessageName: chart.selectedMessageName === '$derived' && !derivedChannels.length ? '' : chart.selectedMessageName,
      selectedChannelKeys: chart.selectedChannelKeys.filter(item => item !== key), hiddenChannelKeys: chart.hiddenChannelKeys.filter(item => item !== key),
      seriesLabels: chart.seriesLabels && Object.fromEntries(Object.entries(chart.seriesLabels).filter(([channel]) => channel !== key)),
      xAxisChannelKey: chart.xAxisChannelKey === key ? '' : chart.xAxisChannelKey,
    })) };
  });
  const unsupported = caps === null || !caps.numericChannels;
  const isLive = status === 'connected' || status === 'ready';
  const hasChartContent = charts.length > 0 && availableChannels.length > 0 && !unsupported;
  const showTwoColumns = layoutMode === 'grid' && contentWidth >= MIN_TWO_COLUMN_WIDTH;
  const isUlgFileSession = config && sessionSourceKind(config) === 'log-file' && config.parser.id === 'ulg';

  useEffect(() => {
    if (!revealChartId || !hasChartContent) return;
    const element = [...(scrollContainerRef.current?.querySelectorAll<HTMLElement>('[data-plot-chart-id]') ?? [])]
      .find(item => item.dataset.plotChartId === revealChartId);
    if (!element) return;
    element.scrollIntoView({ block: 'nearest' });
    element.focus({ preventScroll: true });
    revealPlotChart(sessionId, null);
  }, [hasChartContent, revealChartId, revealPlotChart, sessionId, showTwoColumns]);

  useEffect(() => {
    if (
      !isUlgFileSession
      || status !== 'ready'
      || plotUi.flightOverviewApplied
      || availableChannels.length === 0
    ) {
      return;
    }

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

  // --- Render ---

  const renderContent = () => {
    if (unsupported) {
      return (
        <PanelEmptyState>
          This parser does not expose numeric channels.
        </PanelEmptyState>
      );
    }

    if (!isLive && availableChannels.length === 0) {
      return (
        <PanelEmptyState>
          Connect to observe numeric channels.
        </PanelEmptyState>
      );
    }

    if (isLive && availableChannels.length === 0) {
      return (
        <PanelEmptyState>
          No numeric channels observed yet.
        </PanelEmptyState>
      );
    }

    if (charts.length === 0) {
      return (
        <PanelEmptyState>
          Create a chart and select channels to plot.
        </PanelEmptyState>
      );
    }

    const renderChart = (cfg: PlotChartConfig) => (
      <PlotChartPanel
        key={cfg.id}
        sessionId={sessionId}
        config={cfg}
        messageOptions={messageOptions}
        sampleMap={sampleMap}
        sessionStartedAtMs={startedAt}
        onConfigChange={(next) => handleConfigChange(cfg.id, next)}
        onRemove={() => handleRemove(cfg.id)}
        timelineMode={timelineMode}
        clearEpoch={clearEpoch}
        generation={generation}
        sourceReady={!isReadOnlySession || status === 'ready'}
        onDerived={() => setDerivedTarget(cfg.id)}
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
          <SplitPane
            start={leftCharts.map(renderChart)}
            end={rightCharts.map(renderChart)}
            value={columnSplitPercent}
            onValueChange={setColumnSplitPercent}
            min={MIN_COLUMN_PERCENT}
            max={MAX_COLUMN_PERCENT}
            separatorLabel="Resize plot columns"
          />
        ) : (
          <div>{leftCharts.map(renderChart)}</div>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full bg-slate-950">
      <PanelToolbar>
        <button
          onClick={handleClear}
          disabled={isReadOnlySession}
          title={isReadOnlySession ? 'File samples stay available while the log is open' : 'Clear retained numeric samples'}
          className="px-2 py-0.5 text-xs text-slate-500 hover:text-red-400 transition-colors disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-slate-500"
        >
          Clear Data
        </button>

        <span className="text-slate-500 tabular-nums">
          {messageOptions.length} messages / {availableChannels.length + definitions.length} channels / {charts.length} charts
        </span>
        {derived.busy && definitions.some(definition => !derived.samples[derivedKey(definition.id)]) && <span role="status" className="text-slate-500">Calculating…</span>}

        <PanelToolbarSpacer />
        <AnalysisMenu analysis={analysis} onDerived={() => setDerivedTarget(null)} />

        <div className="flex h-6 items-center overflow-hidden rounded border border-slate-700 bg-slate-950">
          <button
            type="button"
            onClick={() => setLayoutMode('list')}
            className={`flex h-full w-7 items-center justify-center transition-colors ${layoutMode === 'list'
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
            className={`flex h-full w-7 items-center justify-center border-l border-slate-700 transition-colors ${layoutMode === 'grid'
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
          className="flex items-center gap-1 px-2 py-0.5 text-xs bg-emerald-800 hover:bg-emerald-700 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-200 rounded transition-colors"
        >
          <Plus size={12} /> Add Chart
        </button>
      </PanelToolbar>

      {/* Content */}
      <div className="flex-1 overflow-hidden flex flex-col">{renderContent()}</div>
      {Object.entries(derived.errors).length > 0 && <div role="status" className="shrink-0 border-t border-slate-800 px-3 py-1 text-xs text-amber-400">
        {Object.entries(derived.errors).map(([key, error]) => <p key={key}>{definitions.find(item => derivedKey(item.id) === key)?.name}: {error}</p>)}
      </div>}
      {linked && <LinkedTimeline analysis={analysis} />}
      {derivedTarget !== undefined && <DerivedChannelsDialog definitions={definitions} messages={rawMessageOptions}
        onSave={saveDerived} onDelete={deleteDerived} onClose={() => setDerivedTarget(undefined)} />}
    </div>
  );
}
