import { addMessageFieldToPlot, messageFieldChannel, type MessagePlotRequest } from '@src/components/session/messages/messagePlot';
import { defaultConfig } from '@src/components/session/plot/flightOverviewPreset';
import type { ChannelDescriptor, DecodedMessage } from '@src/models/session';
import { useSessionStore } from '@src/store/useSessionStore';
import { beforeEach, describe, expect, it } from 'vitest';
import { sampleBatches } from '../../../fixtures/channelSamples';

beforeEach(() => useSessionStore.setState(useSessionStore.getInitialState(), true));

function setup(parser = 'hlog', peerId?: string): MessagePlotRequest {
  const state = useSessionStore.getState();
  const file = ['ulg', 'hlog', 'hlg'].includes(parser);
  state.addSession({
    id: 's', name: 'Test', parser: { id: parser }, transport: file
      ? { kind: 'file', path: `/test.${parser}`, readOnly: true }
      : { kind: 'tcp-server', host: '127.0.0.1', port: 9000 }
  });
  state.setParserDescriptors([{
    id: parser, displayName: parser, sourceKind: file ? 'file' : 'live', fileExtensions: [],
    capabilities: { decodedView: true, numericChannels: true, txTemplates: false, protocolPanel: null, messageHistory: file }
  }]);
  const name = parser === 'mavlink' ? 'ATTITUDE' : parser === 'line-csv' ? 'csv' : parser === 'ulg' ? 'sensor#1' : `${parser}.sensor`;
  const local = parser === 'mavlink' ? 'roll' : 'acc.1';
  const scoped = (key: string) => peerId ? `peer:${peerId}:${key}` : key;
  const message: DecodedMessage = {
    sessionId: 's', peerId, messageKey: scoped(parser === 'mavlink' ? `${name}/1/1` : name), messageName: name,
    timestampMs: file ? 5000 : 105000, fields: [{ kind: 'number', key: parser === 'mavlink' ? local : `${name}.${local}`, value: 42 }],
  };
  const channel: ChannelDescriptor = {
    sessionId: 's', peerId, channelKey: scoped(`${parser === 'mavlink' ? 'mavlink.' : parser === 'ulg' ? 'ulg.' : ''}${name}.${local}`),
    displayName: local, sourceMessageName: name, sourceFieldKey: parser === 'line-csv' ? `${name}.${local}` : local,
  };
  useSessionStore.setState({
    sessionGenerationById: { s: 4 }, sessionStatusById: { s: file ? 'ready' : 'connected' },
    sessionStartedAtMsById: { s: file ? 0 : 100000 }, channelDescriptorsBySession: { s: [channel] }
  });
  state.applyChannelSamples(sampleBatches([0, 10000].map(timestampMs => ({
    sessionId: 's', peerId, channelKey: channel.channelKey,
    timestampMs: timestampMs + (file ? 0 : 100000), value: 1
  }))));
  return { message, field: message.fields[0], channel, generation: 4, ...(file ? { timestampUs: 5_000_123 } : {}) };
}

describe('Messages to Plot', () => {
  it.each(['hlog', 'ulg', 'hlg', 'mavlink', 'line-csv'])('resolves the actual %s channel and opens the displayed record', parser => {
    const request = setup(parser);
    expect(messageFieldChannel(request.message, request.field)).toEqual(request.channel);
    addMessageFieldToPlot(request);
    const state = useSessionStore.getState();
    const chart = state.plotUiBySession.s.charts[0];
    expect(chart.selectedChannelKeys).toEqual([request.channel.channelKey]);
    expect(chart.paused).toBe(true);
    expect(chart.viewState.x!.min).toBeLessThanOrEqual(5.000123);
    expect(chart.viewState.x!.max).toBeGreaterThanOrEqual(5.000123);
    expect(state.activePanelBySession.s).toBe('plot');
    expect(state.plotRevealBySession.s).toBe(chart.id);
  });

  it('matches peers exactly and ignores nonnumeric or unavailable fields', () => {
    const request = setup('mavlink', 'a');
    const other = { ...request.channel, peerId: 'b', channelKey: 'peer:b:mavlink.ATTITUDE.roll' };
    useSessionStore.setState({ channelDescriptorsBySession: { s: [other, request.channel] } });
    expect(messageFieldChannel(request.message, request.field)?.channelKey).toBe(request.channel.channelKey);
    expect(messageFieldChannel(request.message, { kind: 'string', key: 'roll', value: '42' })).toBeNull();
    useSessionStore.setState({ channelDescriptorsBySession: { s: [other] } });
    expect(messageFieldChannel(request.message, request.field)).toBeNull();
    useSessionStore.setState({ channelDescriptorsBySession: { s: [request.channel] }, channelSamplesBySession: { s: {} } });
    expect(messageFieldChannel(request.message, request.field)).toBeNull();
  });

  it('retains existing chart settings, avoids duplicates and unhides the chosen series', () => {
    const request = setup();
    const chart = {
      ...defaultConfig(), title: 'Existing', height: 430, decimalPlaces: 1,
      selectedChannelKeys: ['other', request.channel.channelKey], hiddenChannelKeys: [request.channel.channelKey],
      seriesLabels: { other: 'Other label' }, viewState: { x: { min: 0, max: 2 }, y: null, xManuallyAdjusted: true }
    };
    useSessionStore.getState().updatePlotUi('s', current => ({ ...current, charts: [chart], layoutMode: 'grid' }));
    addMessageFieldToPlot(request, chart.id);
    const ui = useSessionStore.getState().plotUiBySession.s;
    expect(ui.layoutMode).toBe('grid');
    expect(ui.charts).toHaveLength(1);
    expect(ui.charts[0]).toMatchObject({
      title: 'Existing', height: 430, decimalPlaces: 1, selectedChannelKeys: chart.selectedChannelKeys,
      hiddenChannelKeys: [], seriesLabels: chart.seriesLabels, viewState: { x: { min: 4.000123, max: 6.000123 } }
    });
  });

  it('keeps a custom X chart view and rejects stale sessions or removed targets without creating a chart', () => {
    const request = setup();
    const chart = { ...defaultConfig(), xAxisChannelKey: 'other.x', viewState: { x: { min: 100, max: 200 }, y: null, xManuallyAdjusted: true } };
    useSessionStore.getState().updatePlotUi('s', current => ({ ...current, charts: [chart] }));
    addMessageFieldToPlot(request, chart.id);
    expect(useSessionStore.getState().plotUiBySession.s.charts[0].viewState).toEqual(chart.viewState);
    expect(() => addMessageFieldToPlot(request, 'removed')).toThrow('removed');
    useSessionStore.setState({ sessionGenerationById: { s: 5 } });
    expect(() => addMessageFieldToPlot(request)).toThrow('session has changed');
    expect(useSessionStore.getState().plotUiBySession.s.charts).toHaveLength(1);
  });

  it('does not offer a channel that merges multiple MAVLink sources on the same transport', () => {
    const request = setup('mavlink');
    useSessionStore.getState().applyDecodedMessages([request.message, { ...request.message, messageKey: 'ATTITUDE/2/1' }]);
    expect(messageFieldChannel(request.message, request.field)).toBeNull();
  });

  it('rejects a target switched to 3D while the field picker was open', () => {
    const request = setup();
    const chart = { ...defaultConfig(), dimension: '3d' as const };
    useSessionStore.getState().updatePlotUi('s', ui => ({ ...ui, charts: [chart] }));
    expect(() => addMessageFieldToPlot(request, chart.id)).toThrow('now 3D');
    expect(useSessionStore.getState().plotUiBySession.s.charts[0]).toBe(chart);
  });

  it('requires retained numeric samples and cleans up the pending chart reveal', () => {
    const request = setup();
    useSessionStore.setState({ channelSamplesBySession: { s: {} } });
    expect(messageFieldChannel(request.message, request.field)).toBeNull();
    useSessionStore.getState().applyChannelSamples(sampleBatches([{ sessionId: 's', channelKey: request.channel.channelKey, timestampMs: 5000.123, value: 1 }]));
    addMessageFieldToPlot(request);
    expect(useSessionStore.getState().plotUiBySession.s.charts[0].viewState.x!.max).toBeGreaterThan(5.000123);
    useSessionStore.getState().removeSessionDef('s');
    expect(useSessionStore.getState().plotRevealBySession.s).toBeUndefined();
  });
});
