import { localFieldKey } from '../../../models/fieldNames';
import { channelMessageIdentity, mavlinkChannelSource } from '../../../models/channelSource';
import type { ChannelDescriptor, DecodedField, DecodedMessage } from '../../../models/session';
import { useSessionStore } from '../../../store/useSessionStore';
import { LIVE_WINDOW_S, MIN_X_SPAN_S } from '../plot/constants';
import { defaultConfig } from '../plot/flightOverviewPreset';
import { sampleTimeRange } from '../plot/sampleWindow';

export interface MessagePlotRequest {
  message: DecodedMessage;
  field: DecodedField;
  channel: ChannelDescriptor;
  generation: number;
  timestampUs?: number;
}

export function messageFieldChannel(message: DecodedMessage, field: DecodedField): ChannelDescriptor | null {
  if (field.kind !== 'number') return null;
  const state = useSessionStore.getState();
  const session = state.sessionsById[message.sessionId];
  if (!session) return null;
  const caps = state.parserDescriptors.find(parser => parser.id === session.parser.id)?.capabilities ?? null;
  if (!caps?.numericChannels) return null;
  // Some protocols aggregate numeric channels across logical sources on one transport.
  // Such a channel cannot identify an individual source's inspected record.
  const sources = Object.values(state.decodedGroupsBySession[session.id] ?? {})
    .filter(group => group.messageName === message.messageName && group.lastMessage.peerId === message.peerId);
  const ambiguous = sources.some(group => group.messageKey !== message.messageKey);
  const key = localFieldKey(message, field.key);
  const matches = (state.channelDescriptorsBySession[session.id] ?? []).filter(channel => {
    if (channel.peerId !== message.peerId || channel.sourceMessageName !== message.messageName
      || channel.sourceFieldKey === undefined || localFieldKey(message, channel.sourceFieldKey) !== key
      || !(state.channelSamplesBySession[session.id]?.[channel.channelKey]?.length)) return false;
    const source = mavlinkChannelSource(channel);
    return source ? source.systemId === Number(message.meta?.systemId) && source.componentId === Number(message.meta?.componentId) : !ambiguous;
  });
  return matches.length === 1 ? matches[0] : null;
}

/** Add only this channel, preserving the chart's other fields and presentation. */
export function addMessageFieldToPlot(request: MessagePlotRequest, chartId?: string): void {
  const { message, field, channel, generation, timestampUs } = request;
  const state = useSessionStore.getState();
  const session = state.sessionsById[message.sessionId];
  if (!session || (state.sessionGenerationById[session.id] ?? 0) !== generation) {
    throw new Error('The session has changed. Open the field menu again.');
  }
  if (messageFieldChannel(message, field)?.channelKey !== channel.channelKey) {
    throw new Error('This field no longer has plot data. Open the field menu again.');
  }
  const existing = state.plotUiBySession[session.id]?.charts.find(chart => chart.id === chartId);
  if (chartId && !existing) throw new Error('This chart has been removed. Choose another chart.');
  if (existing?.dimension === '3d') throw new Error('This chart is now 3D. Choose a 2D chart or create a new chart.');
  const chart = existing ?? defaultConfig(true);
  const sourceTime = session.transport.kind === 'file';
  const time = sourceTime ? (timestampUs ?? message.timestampMs * 1000) / 1e6
    : (message.timestampMs - (state.sessionStartedAtMsById[session.id] ?? 0)) / 1000;
  const range = sampleTimeRange(state.channelSamplesBySession[session.id] ?? {}, [channel.channelKey],
    state.sessionStartedAtMsById[session.id] ?? 0, sourceTime ? 'source-relative' : 'runtime-relative');
  const span = Math.max(MIN_X_SPAN_S, chart.viewState.x ? chart.viewState.x.max - chart.viewState.x.min : LIVE_WINDOW_S);
  // Keep the inspected record in view, including exact HLOG times between preview samples.
  const start = Math.min(range?.min ?? time, time);
  const end = Math.max(range?.max ?? time, time);
  const width = range ? Math.max(MIN_X_SPAN_S, Math.min(span, end - start)) : span;
  const min = range ? Math.max(start, Math.min(time - width / 2, end - width)) : time - width / 2;
  const next = {
    ...chart,
    selectedMessageName: channelMessageIdentity(channel)!,
    selectedChannelKeys: chart.selectedChannelKeys.includes(channel.channelKey)
      ? chart.selectedChannelKeys : [...chart.selectedChannelKeys, channel.channelKey],
    hiddenChannelKeys: chart.hiddenChannelKeys.filter(key => key !== channel.channelKey),
    ...(!chart.xAxisChannelKey ? {
      paused: true,
      viewState: { ...chart.viewState, x: { min, max: min + width }, xManuallyAdjusted: true },
    } : {}),
  };
  state.updatePlotUi(session.id, current => ({
    ...current,
    charts: existing ? current.charts.map(item => item.id === chart.id ? next : item) : [...current.charts, next],
  }));
  state.revealPlotChart(session.id, chart.id);
  state.setSessionActivePanel(session.id, 'plot');
}
