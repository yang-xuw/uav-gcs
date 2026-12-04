import { derivedKey } from '../components/session/analysis/derivedEngine';
import { compileExpression } from '../components/session/analysis/expression';
import { defaultConfig } from '../components/session/plot/flightOverviewPreset';
import type { DerivedChannel, PlotPanelUiState } from '../models/plot';
import { useSessionStore } from '../store/useSessionStore';

export const MIN_PLOT_COLUMN_PERCENT = 30;
export const MAX_PLOT_COLUMN_PERCENT = 70;

export function prepareDerivedChannel(definition: DerivedChannel, availableChannels: ReadonlySet<string>): DerivedChannel {
  const name = definition.name.trim();
  if (!name) throw new Error('Enter a name for the curve.');
  if (definition.inputs.some(input => !availableChannels.has(input.channelKey) || input.channelKey.startsWith('$derived/'))) {
    throw new Error('Select an available field for every input.');
  }
  compileExpression(definition.expression, definition.inputs.map(input => input.alias));
  return { ...definition, name, unit: definition.unit.trim() };
}

export function saveDerivedChannel(
  current: PlotPanelUiState, definition: DerivedChannel, readOnly: boolean, targetChartId?: string | null,
): PlotPanelUiState {
  const existing = current.derivedChannels ?? [];
  if (existing.some(item => item.id === definition.id)) {
    return { ...current, derivedChannels: existing.map(item => item.id === definition.id ? definition : item) };
  }
  const target = current.charts.find(chart => chart.id === targetChartId && chart.dimension !== '3d')
    ?? current.charts.find(chart => chart.dimension !== '3d');
  const chart = target ?? defaultConfig(readOnly);
  const next = { ...chart, selectedMessageName: '$derived', selectedChannelKeys: [...chart.selectedChannelKeys, derivedKey(definition.id)] };
  return { ...current, derivedChannels: [...existing, definition],
    charts: target ? current.charts.map(item => item.id === target.id ? next : item) : [...current.charts, next] };
}

export function removeDerivedChannel(current: PlotPanelUiState, id: string): PlotPanelUiState {
  const key = derivedKey(id);
  const derivedChannels = current.derivedChannels?.filter(item => item.id !== id) ?? [];
  return { ...current, derivedChannels, charts: current.charts.map(chart => ({ ...chart,
    selectedMessageName: chart.selectedMessageName === '$derived' && !derivedChannels.length ? '' : chart.selectedMessageName,
    selectedChannelKeys: chart.selectedChannelKeys.filter(item => item !== key),
    hiddenChannelKeys: chart.hiddenChannelKeys.filter(item => item !== key),
    seriesLabels: chart.seriesLabels && Object.fromEntries(Object.entries(chart.seriesLabels).filter(([channel]) => channel !== key)),
    xAxisChannelKey: chart.xAxisChannelKey === key ? '' : chart.xAxisChannelKey,
  })) };
}

export function clearPlotData(sessionId: string, peerId: string | null): void {
  const state = useSessionStore.getState();
  state.clearChannelSamples(sessionId, peerId);
  state.updatePlotUi(sessionId, current => ({ ...current, clearEpoch: current.clearEpoch + 1 }));
}
