import { buildMessageOptions } from '../../components/session/plot/channelOptions';
import { derivedKey } from '../../components/session/analysis/derivedEngine';
import type { PlotAxisRange, PlotChartConfig, PlotMessageOption } from '../../models/plot';
import { EMPTY_CHANNEL_SAMPLES, EMPTY_PLOT_PANEL_UI_STATE } from '../../store/session/defaults';
import { filterChannelDescriptorsByPeer, filterChannelSamplesByPeer } from '../../store/session/peerFilters';
import { numberArg, objectArg, readSessionTarget, stringArg } from './applicationArguments';
import type { AutomationArguments } from './types';

export const nullable = (schema: unknown) => ({ anyOf: [{ type: 'null' }, schema] });
export const rangeProperty = { type: 'object', additionalProperties: false, required: ['min', 'max'],
  properties: { min: { type: 'number' }, max: { type: 'number' } } };

export function readPlotRange(value: unknown): PlotAxisRange | null {
  if (value === null) return null;
  const args = objectArg(value, 'range');
  const min = numberArg(args, 'min');
  const max = numberArg(args, 'max');
  if (min >= max || !Number.isFinite(max - min)) throw new Error('The range requires a finite span and min below max.');
  return { min, max };
}

export function readPlotTarget(args: AutomationArguments) {
  const target = readSessionTarget(args);
  const { sessionId, state, config } = target;
  if (!state.parserDescriptors.find(parser => parser.id === config.parser.id)?.capabilities.numericChannels) {
    throw new Error('The parser does not expose numeric channels.');
  }
  const live = config.transport.kind !== 'file';
  const timelineMode = live ? 'runtime-relative' as const : 'source-relative' as const;
  const peerId = state.selectedPeerBySession[sessionId] ?? null;
  const offsetMs = live ? state.sessionStartedAtMsById[sessionId] ?? 0 : 0;
  const plot = state.plotUiBySession[sessionId] ?? EMPTY_PLOT_PANEL_UI_STATE;
  return { ...target, live, timelineMode, peerId, offsetMs, plot };
}

export type PlotTarget = ReturnType<typeof readPlotTarget>;

export function plotSamples({ state, sessionId }: PlotTarget, peerId: string | null) {
  return filterChannelSamplesByPeer(state.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES, peerId);
}

export function plotMessages(target: PlotTarget, includeDerived: boolean): PlotMessageOption[] {
  const { state, sessionId, peerId, plot } = target;
  const descriptors = filterChannelDescriptorsByPeer(state.channelDescriptorsBySession[sessionId] ?? [], peerId);
  const messages = buildMessageOptions(descriptors, plotSamples(target, peerId));
  if (includeDerived && plot.derivedChannels?.length) {
    messages.push({ messageName: '$derived', displayName: 'Calculated curves', fields: plot.derivedChannels.map(definition => ({
      channelKey: derivedKey(definition.id), fieldKey: definition.id, displayName: definition.name, unit: definition.unit,
    })) });
  }
  return messages;
}

export function readChart(target: PlotTarget, args: AutomationArguments): PlotChartConfig {
  const chartId = stringArg(args, 'chartId');
  const chart = target.plot.charts.find(item => item.id === chartId);
  if (!chart) throw new Error('The chart is unavailable in this session.');
  return chart;
}

export function replaceChart(target: PlotTarget, chart: PlotChartConfig): void {
  target.state.updatePlotUi(target.sessionId, current => ({ ...current,
    charts: current.charts.some(item => item.id === chart.id)
      ? current.charts.map(item => item.id === chart.id ? chart : item) : [...current.charts, chart],
  }));
}
