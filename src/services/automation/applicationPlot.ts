import { derivedKey } from '../../components/session/analysis/derivedEngine';
import { StatisticsReader } from '../../components/session/analysis/StatisticsReader';
import { sampleBounds } from '../../components/session/analysis/workerTransfer';
import { MAX_DECIMAL_PLACES, MIN_CHART_HEIGHT } from '../../components/session/plot/constants';
import { defaultConfig } from '../../components/session/plot/flightOverviewPreset';
import { orderedSamples } from '../../components/session/plot/sampleWindow';
import { defaultSpatialConfig } from '../../components/session/plot3d/config';
import { ChannelSampleBuffer, type ChannelSampleMap } from '../../data/ChannelSampleBuffer';
import type { DerivedChannel, PlotChartConfig } from '../../models/plot';
import {
  clearPlotData, MAX_PLOT_COLUMN_PERCENT, MIN_PLOT_COLUMN_PERCENT, prepareDerivedChannel, removeDerivedChannel, saveDerivedChannel,
} from '../plotConfiguration';
import { captureSessionAnalysis, getSessionAnalysis } from '../sessionAnalysis';
import { calculateDerivedSamples, MAX_ANALYSIS_SAMPLES } from './applicationDerived';
import {
  applicationTool, booleanArg, boundedPage, currentSessionTarget, enumArg, identifier, numberArg, objectArg,
  pageProperties, peerArg, peerProperty, sessionProperties, sessionRequired, stringArg, stringList,
} from './applicationArguments';
import { nullable, plotMessages, plotSamples, rangeProperty, readChart, readPlotRange, readPlotTarget, replaceChart, type PlotTarget } from './applicationPlotContext';
import { speedProperty } from './applicationSpatial';
import type { AutomationArguments, AutomationTool } from './types';

const chartProperties = { ...sessionProperties, chartId: identifier };
const chartRequired = [...sessionRequired, 'chartId'];
const channelKeysProperty = { type: 'array', maxItems: 64, uniqueItems: true, items: identifier };
const MAX_STATISTICS_CHANNELS = 16;

function chartPatch(args: AutomationArguments, current: PlotChartConfig, target: PlotTarget): PlotChartConfig {
  const next = { ...current };
  if (args.title !== undefined) next.title = stringArg(args, 'title');
  if (args.dimension !== undefined) next.dimension = enumArg(args, 'dimension', ['2d', '3d']);
  if (args.height !== undefined) next.height = numberArg(args, 'height');
  if (args.paused !== undefined) {
    next.paused = booleanArg(args, 'paused');
    if (!target.live && !next.paused) throw new Error('File charts use the complete retained window.');
  }
  if (args.dragMode !== undefined) next.dragMode = enumArg(args, 'dragMode', ['pan', 'zoom']);
  if (args.yMode !== undefined) next.yMode = enumArg(args, 'yMode', ['auto', 'fixed']);
  if (args.decimalPlaces !== undefined) next.decimalPlaces = numberArg(args, 'decimalPlaces');
  if (args.selectedMessageName !== undefined) next.selectedMessageName = stringArg(args, 'selectedMessageName');
  if (args.selectedChannelKeys !== undefined) next.selectedChannelKeys = stringList(args.selectedChannelKeys, 'selectedChannelKeys');
  if (args.xAxisChannelKey !== undefined) {
    next.xAxisChannelKey = stringArg(args, 'xAxisChannelKey');
    if (next.xAxisChannelKey !== current.xAxisChannelKey) {
      next.viewState = { ...next.viewState, x: null, xManuallyAdjusted: false };
      if (next.xAxisChannelKey) next.measurementRange = null;
    }
  }
  if (args.fixedYRange !== undefined) {
    next.fixedYRange = readPlotRange(args.fixedYRange);
    next.viewState = { ...next.viewState, y: next.fixedYRange };
  }
  if (args.xRange !== undefined) {
    const x = readPlotRange(args.xRange);
    next.viewState = { ...next.viewState, x, xManuallyAdjusted: Boolean(x && next.paused) };
  }
  if (args.measurementRange !== undefined) next.measurementRange = readPlotRange(args.measurementRange);
  if (next.measurementRange && next.xAxisChannelKey && args.measurementRange !== undefined) {
    throw new Error('Interval measurement requires a time axis.');
  }
  if (args.hiddenChannelKeys !== undefined) next.hiddenChannelKeys = stringList(args.hiddenChannelKeys, 'hiddenChannelKeys');
  if (args.seriesLabels !== undefined) {
    const labels = objectArg(args.seriesLabels, 'seriesLabels');
    next.seriesLabels = Object.fromEntries(Object.keys(labels).map(key => [key, stringArg(labels, key)]));
  }
  if (args.selectedChannelKeys !== undefined || args.hiddenChannelKeys !== undefined) {
    const selected = new Set(next.selectedChannelKeys);
    if (args.hiddenChannelKeys !== undefined && next.hiddenChannelKeys.some(key => !selected.has(key))) {
      throw new Error('Hidden fields must be selected on the chart.');
    }
    next.hiddenChannelKeys = next.hiddenChannelKeys.filter(key => selected.has(key));
  }
  if (next.dimension === '3d' && !next.spatial) next.spatial = defaultSpatialConfig(target.live);
  return next;
}

function validateChartBindings(args: AutomationArguments, chart: PlotChartConfig, target: PlotTarget): void {
  if (args.selectedMessageName === undefined && args.selectedChannelKeys === undefined && args.xAxisChannelKey === undefined) return;
  const messages = plotMessages(target, true);
  const keys = new Set(messages.flatMap(message => message.fields.map(field => field.channelKey)));
  if (args.selectedMessageName !== undefined && chart.selectedMessageName
    && !messages.some(message => message.messageName === chart.selectedMessageName)) throw new Error('The plot message is unavailable for the selected peer.');
  if (args.selectedChannelKeys !== undefined && chart.selectedChannelKeys.some(key => !keys.has(key))) {
    throw new Error('A selected channel is unavailable for the selected peer.');
  }
  if (args.xAxisChannelKey !== undefined && chart.xAxisChannelKey && !keys.has(chart.xAxisChannelKey)) {
    throw new Error('The X-axis channel is unavailable for the selected peer.');
  }
}

function statisticsBudget(samples: ChannelSampleMap, keys: string[], minMs: number, maxMs: number): void {
  let count = 0;
  for (const key of keys) {
    const source = Object.hasOwn(samples, key) ? samples[key] : ChannelSampleBuffer.empty;
    if (!(source instanceof ChannelSampleBuffer && source.timeOrdered) && source.length > MAX_ANALYSIS_SAMPLES) {
      throw new Error('The unsorted channel exceeds the statistics sample budget.');
    }
    const [start, end] = sampleBounds(orderedSamples(source), minMs, maxMs);
    count += end - start;
    if (count > MAX_ANALYSIS_SAMPLES) throw new Error('The interval exceeds the statistics sample budget. Choose a smaller interval.');
  }
}

export const applicationPlot: AutomationTool[] = [
  applicationTool('plot_get', 'workspace', 'read', 'Read charts or calculated curves, layout and linked time state for one session.',
    { ...sessionProperties, ...pageProperties, kind: { enum: ['charts', 'derived'] } }, sessionRequired, args => {
      const target = readPlotTarget(args);
      const { sessionId, generation, peerId, timelineMode, offsetMs, plot } = target;
      const kind = args.kind === undefined ? 'charts' : enumArg(args, 'kind', ['charts', 'derived']);
      const items: readonly (PlotChartConfig | DerivedChannel)[] = kind === 'charts' ? plot.charts : plot.derivedChannels ?? [];
      return { sessionId, generation, peerId, timelineMode, timeOriginMs: offsetMs, kind,
        layoutMode: plot.layoutMode, columnSplitPercent: plot.columnSplitPercent,
        analysis: captureSessionAnalysis(sessionId) ?? plot.analysis ?? null, ...boundedPage(items, args, item => item) };
    }),

  applicationTool('plot_layout', 'workspace', 'idempotent', 'Set the chart layout or the first column’s percentage in grid mode.',
    { ...sessionProperties, layoutMode: { enum: ['list', 'grid'] }, columnSplitPercent: { type: 'number', minimum: MIN_PLOT_COLUMN_PERCENT, maximum: MAX_PLOT_COLUMN_PERCENT } },
    sessionRequired, args => {
      const { state, sessionId, generation, plot } = readPlotTarget(args);
      const layoutMode = args.layoutMode === undefined ? plot.layoutMode : enumArg(args, 'layoutMode', ['list', 'grid']);
      const columnSplitPercent = args.columnSplitPercent === undefined ? plot.columnSplitPercent : numberArg(args, 'columnSplitPercent');
      state.updatePlotUi(sessionId, current => ({ ...current, layoutMode, columnSplitPercent }));
      return { sessionId, generation, layoutMode, columnSplitPercent };
    }),

  applicationTool('plot_chart_upsert', 'workspace', 'additive', 'Create a chart or change an existing chart’s dimension, selected channels, labels, axis limits, pause state or interval.',
    { ...chartProperties, dimension: { enum: ['2d', '3d'] }, title: { type: 'string', maxLength: 255 },
      selectedMessageName: { type: 'string', maxLength: 512 }, selectedChannelKeys: channelKeysProperty, hiddenChannelKeys: channelKeysProperty,
      seriesLabels: { type: 'object', maxProperties: 64, propertyNames: identifier, additionalProperties: { type: 'string', maxLength: 255 } },
      xAxisChannelKey: { type: 'string', maxLength: 512, description: 'Use an empty string for time.' },
      height: { type: 'integer', minimum: MIN_CHART_HEIGHT, maximum: 10000 }, paused: { type: 'boolean' },
      yMode: { enum: ['auto', 'fixed'] }, dragMode: { enum: ['pan', 'zoom'] },
      decimalPlaces: { type: 'integer', minimum: 0, maximum: MAX_DECIMAL_PLACES },
      fixedYRange: nullable(rangeProperty), xRange: nullable(rangeProperty), measurementRange: nullable(rangeProperty),
      reveal: { type: 'boolean', description: 'Scroll to this chart when the Plots panel is visible.' } }, sessionRequired, args => {
      const target = readPlotTarget(args);
      const chart = args.chartId === undefined ? defaultConfig(!target.live, crypto.randomUUID()) : readChart(target, args);
      const next = chartPatch(args, chart, target);
      validateChartBindings(args, next, target);
      replaceChart(target, next);
      if (args.reveal === true) target.state.revealPlotChart(target.sessionId, next.id);
      return { sessionId: target.sessionId, generation: target.generation, chartId: next.id, dimension: next.dimension ?? '2d' };
    }),

  applicationTool('plot_chart_remove', 'workspace', 'destructive-idempotent', 'Remove one chart from the Plot workspace.',
    chartProperties, chartRequired, args => {
      const target = readPlotTarget(args);
      const chart = readChart(target, args);
      target.state.updatePlotUi(target.sessionId, current => ({ ...current, charts: current.charts.filter(item => item.id !== chart.id) }));
      return { sessionId: target.sessionId, generation: target.generation, chartId: chart.id, removed: true };
    }),

  applicationTool('plot_derived_upsert', 'workspace', 'additive', 'Create or edit an arithmetic calculated curve using numeric field inputs. New curves are added to a 2D chart.',
    { ...sessionProperties, derivedId: identifier, targetChartId: identifier, name: { ...identifier, maxLength: 255 },
      unit: { type: 'string', maxLength: 128 }, expression: { type: 'string', minLength: 1, maxLength: 2048 },
      inputs: { type: 'array', minItems: 1, maxItems: 26, items: { type: 'object', required: ['alias', 'channelKey'],
        additionalProperties: false, properties: { alias: { type: 'string', pattern: '^[A-Z]$' }, channelKey: identifier } } },
      interpolation: { enum: ['linear', 'previous'] } }, [...sessionRequired, 'name', 'expression', 'inputs'], args => {
      const target = readPlotTarget(args);
      const id = args.derivedId === undefined ? crypto.randomUUID() : stringArg(args, 'derivedId');
      if (args.derivedId !== undefined && !target.plot.derivedChannels?.some(item => item.id === id)) throw new Error('The calculated curve was not found.');
      const targetId = args.targetChartId === undefined ? null : stringArg(args, 'targetChartId');
      if (targetId !== null && !target.plot.charts.some(chart => chart.id === targetId && chart.dimension !== '3d')) {
        throw new Error('Choose an available 2D target chart.');
      }
      if (!Array.isArray(args.inputs)) throw new Error('Supply a list of input fields.');
      const inputs = args.inputs.map(value => {
        const input = objectArg(value, 'input');
        return { alias: stringArg(input, 'alias'), channelKey: stringArg(input, 'channelKey') };
      });
      const available = new Set(plotMessages(target, false).flatMap(message => message.fields.map(field => field.channelKey)));
      const definition = prepareDerivedChannel({ id, name: stringArg(args, 'name'), unit: args.unit === undefined ? '' : stringArg(args, 'unit'),
        expression: stringArg(args, 'expression'), inputs,
        interpolation: args.interpolation === undefined ? 'linear' : enumArg(args, 'interpolation', ['linear', 'previous']) }, available);
      target.state.updatePlotUi(target.sessionId, current => saveDerivedChannel(current, definition, !target.live, targetId));
      return { sessionId: target.sessionId, generation: target.generation, derivedId: id, channelKey: derivedKey(id) };
    }),

  applicationTool('plot_derived_remove', 'workspace', 'destructive-idempotent', 'Remove a calculated curve and its plotted references.',
    { ...sessionProperties, derivedId: identifier }, [...sessionRequired, 'derivedId'], args => {
      const { state, sessionId, generation, plot } = readPlotTarget(args);
      const id = stringArg(args, 'derivedId');
      if (!plot.derivedChannels?.some(item => item.id === id)) throw new Error('The calculated curve was not found.');
      state.updatePlotUi(sessionId, current => removeDerivedChannel(current, id));
      return { sessionId, generation, derivedId: id, removed: true };
    }),

  applicationTool('plot_analysis', 'workspace', 'idempotent', 'Read or control the linked timeline, playback speed and time interval. Times use seconds relative to the named origin.',
    { ...sessionProperties, linked: { type: 'boolean' }, interval: nullable(rangeProperty),
      timeSeconds: { type: 'number' }, speed: speedProperty, playback: { enum: ['play', 'pause', 'follow', 'start'] } }, sessionRequired, args => {
      const { sessionId, generation, peerId, timelineMode, offsetMs } = readPlotTarget(args);
      const analysis = getSessionAnalysis(sessionId);
      const action = args.playback === undefined ? null : enumArg(args, 'playback', ['play', 'pause', 'follow', 'start']);
      const interval = args.interval === undefined ? undefined : readPlotRange(args.interval);
      if ((args.timeSeconds !== undefined || action === 'start' || action === 'follow' || action === 'play') && !analysis.range) {
        throw new Error('The selected source has no time range.');
      }
      if (action === 'follow' && !analysis.live) throw new Error('Live following requires a live session.');
      if (action === 'play' && analysis.range?.min === analysis.range?.max) throw new Error('Playback requires a nonempty time span.');
      const linked = args.linked === undefined ? analysis.getSnapshot().linked : booleanArg(args, 'linked');
      if (!linked && (action === 'play' || action === 'follow')) throw new Error('Link the timeline before starting playback or following live data.');
      if (args.linked !== undefined) analysis.setLinked(linked);
      if (interval !== undefined) analysis.setInterval(interval);
      if (args.timeSeconds !== undefined) analysis.seek(numberArg(args, 'timeSeconds'));
      if (args.speed !== undefined) analysis.playback.setSpeed(numberArg(args, 'speed'));
      switch (action) {
        case 'start': if (analysis.range) analysis.seek(analysis.range.min); break;
        case 'follow': analysis.playback.follow(); break;
        case 'pause': analysis.playback.pause(); break;
        case 'play': analysis.playback.play(); break;
      }
      return { sessionId, generation, peerId, timelineMode, timeOriginMs: offsetMs, range: analysis.range,
        ...analysis.capture(), playing: analysis.playback.getSnapshot().playing };
    }),

  applicationTool('plot_statistics', 'data', 'read', 'Compute sample-weighted interval statistics for selected numeric or calculated channels. Max 16 channels and 500,000 samples per request.',
    { ...chartProperties, peerId: peerProperty, interval: rangeProperty,
      channelKeys: { ...channelKeysProperty, maxItems: MAX_STATISTICS_CHANNELS, minItems: 1 } }, sessionRequired, (args, context) => {
      const target = readPlotTarget(args);
      const { sessionId, generation, timelineMode, offsetMs, plot } = target;
      const peerId = args.peerId === undefined ? target.peerId : peerArg(args);
      const chart = args.chartId === undefined ? null : readChart(target, args);
      const keys = args.channelKeys === undefined ? chart?.selectedChannelKeys.filter(key => !chart.hiddenChannelKeys.includes(key)) ?? []
        : stringList(args.channelKeys, 'channelKeys');
      if (!keys.length || keys.length > MAX_STATISTICS_CHANNELS) throw new Error('Choose one to sixteen channels.');
      const analysis = captureSessionAnalysis(sessionId) ?? plot.analysis;
      const interval = args.interval === undefined ? chart?.measurementRange ?? analysis?.interval : readPlotRange(args.interval);
      if (!interval) throw new Error('Specify an interval or measure one in Plots.');
      if (args.interval === undefined && peerId !== target.peerId) throw new Error('Specify an explicit interval for a different peer.');
      const minMs = interval.min * 1000 + offsetMs;
      const maxMs = interval.max * 1000 + offsetMs;
      if (!Number.isFinite(minMs) || !Number.isFinite(maxMs)) throw new Error('The interval is outside the supported time range.');
      const raw = plotSamples(target, peerId);
      const definitions = plot.derivedChannels?.filter(definition => keys.includes(derivedKey(definition.id))) ?? [];
      const derivedIds = new Set(definitions.map(definition => derivedKey(definition.id)));
      const descriptors = target.state.channelDescriptorsBySession[sessionId] ?? [];
      for (const key of keys) {
        if (!derivedIds.has(key) && !Object.hasOwn(raw, key)
          && !descriptors.some(channel => channel.channelKey === key && (peerId === null || channel.peerId === peerId))) {
          throw new Error(`Channel ${JSON.stringify(key)} is unavailable from the selected source.`);
        }
      }
      return context.startTask('Calculate plot statistics', async task => {
        const samples = await calculateDerivedSamples(target, definitions, raw, task.signal);
        statisticsBudget(samples, keys, minMs, maxMs);
        const reader = new StatisticsReader();
        const abort = () => reader.dispose();
        task.signal.addEventListener('abort', abort, { once: true });
        try {
          task.signal.throwIfAborted();
          const result = await reader.read({ keys, samples, range: interval, offsetMs });
          task.signal.throwIfAborted();
          currentSessionTarget(target);
          return { sessionId, generation, peerId, timelineMode, timeOriginMs: offsetMs, range: result.range,
            rows: result.rows.map(row => ({ ...row, unit: definitions.find(item => derivedKey(item.id) === row.key)?.unit
              ?? descriptors.find(item => item.channelKey === row.key)?.unit ?? null })) };
        } finally {
          task.signal.removeEventListener('abort', abort);
          reader.dispose();
        }
      });
    }),

  applicationTool('plot_clear_data', 'workspace', 'destructive-idempotent', 'Clear retained numeric samples in a live session. Omit peerId to use the plot’s current peer filter.',
    { ...sessionProperties, peerId: peerProperty }, sessionRequired, (args, context) => {
      const target = readPlotTarget(args);
      if (!target.live) throw new Error('A read-only file retains its samples while open.');
      const { sessionId, generation, state } = target;
      const peerId = args.peerId === undefined ? target.peerId : peerArg(args);
      if (peerId !== null && !state.peersBySession[sessionId]?.some(peer => peer.peerId === peerId)) throw new Error('The peer is unavailable.');
      return context.startTask('Clear plot data', async task => {
        const current = currentSessionTarget(target);
        if (peerId !== null && !current.state.peersBySession[sessionId]?.some(peer => peer.peerId === peerId)) throw new Error('The peer is unavailable.');
        task.setCancellable(false);
        clearPlotData(sessionId, peerId);
        return { sessionId, generation, peerId, cleared: true };
      });
    }),
];
