import PlotChartPanel from '@src/components/session/PlotChartPanel';
import type { ChannelSampleMap } from '@src/data/ChannelSampleBuffer';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import type { PlotChartConfig, PlotFieldOption, PlotMessageOption } from '@src/models/plot';
import type { SessionPlotQueryResponse } from '@src/models/session';
import { THEME_CHANGE_EVENT } from '@src/services/theme';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridgeMocks = vi.hoisted(() => ({
  querySessionPlotData: vi.fn(),
}));

const plotMocks = vi.hoisted(() => ({
  instances: [] as unknown[],
}));

vi.mock('@src/services/SessionBridge', async () => {
  const actual = await vi.importActual<typeof import('@src/services/SessionBridge')>(
    '@src/services/SessionBridge',
  );
  return {
    ...actual,
    querySessionPlotData: bridgeMocks.querySessionPlotData,
  };
});

vi.mock('uplot', () => {
  class MockUPlot {
    static orient = vi.fn();

    width: number;
    height: number;
    mode: number;
    data: unknown;
    series: Array<Record<string, unknown>>;
    axes: Array<{ values: (plot: unknown, ticks: number[]) => string[]; }>;
    hooks: { setSelect: Array<(plot: MockUPlot) => void>; };
    cursorPointsShow: unknown;
    scales = {
      x: { min: null as number | null, max: null as number | null },
      y: { min: null as number | null, max: null as number | null },
    };
    cursor = {
      left: null as number | null,
      top: null as number | null,
      drag: { x: false, y: false, setScale: false },
    };
    select = { left: 0, top: 0, width: 0, height: 0 };
    over = document.createElement('div');

    constructor(
      options: {
        width: number;
        height: number;
        mode?: number;
        series: Array<Record<string, unknown>>;
        axes: Array<{ values: (plot: unknown, ticks: number[]) => string[]; }>;
        hooks: { setSelect: Array<(plot: MockUPlot) => void>; };
        cursor?: { points?: { show?: unknown; }; };
      },
      data: unknown,
      target: HTMLElement,
    ) {
      this.width = options.width;
      this.height = options.height;
      this.mode = options.mode ?? 1;
      this.series = options.series.map((series) => ({ ...series, show: true }));
      this.axes = options.axes;
      this.hooks = options.hooks;
      this.cursorPointsShow = options.cursor?.points?.show;
      this.data = data;
      target.appendChild(this.over);
      plotMocks.instances.push(this);
    }

    batch(callback: (plot: MockUPlot) => void) {
      callback(this);
      const dataLength = Array.isArray(this.data) ? this.data.length : 0;
      if (this.series.length !== dataLength) {
        throw new Error('uPlot committed mismatched series and data lengths');
      }
    }

    setSeries = vi.fn((index: number, options: { show?: boolean; }) => {
      if (options.show != null) this.series[index].show = options.show;
      if (this.mode === 2) {
        this.scales.x = { min: null, max: null };
        this.scales.y = { min: null, max: null };
      }
    });

    setScale = vi.fn((key: 'x' | 'y', range: { min: number; max: number; }) => {
      this.scales[key] = { ...range };
    });

    setData = vi.fn((data: unknown) => {
      this.data = data;
    });

    addSeries = vi.fn((series: Record<string, unknown>, index: number) => {
      this.series.splice(index, 0, { ...series, show: true });
    });

    delSeries = vi.fn((index: number) => {
      if (this.cursorPointsShow === false) {
        throw new Error('uPlot cannot remove a series without a cursor-point element');
      }
      this.series.splice(index, 1);
    });

    setSelect = vi.fn(
      (selection: { left: number; top: number; width: number; height: number; }) => {
        this.select = selection;
      },
    );

    setCursor = vi.fn((cursor: { left: number; top: number; }) => {
      this.cursor.left = cursor.left;
      this.cursor.top = cursor.top;
    });

    setSize = vi.fn((size: { width: number; height: number; }) => {
      this.width = size.width;
      this.height = size.height;
    });

    posToVal = vi.fn((value: number) => value);
    valToPos = vi.fn((value: number) => value);
    redraw = vi.fn();
    destroy = vi.fn();
  }

  return { default: MockUPlot };
});

interface PlotMockInstance {
  data: number[][];
  over: HTMLDivElement;
  axes: Array<{ values: (plot: unknown, ticks: number[]) => string[]; }>;
  hooks: { setSelect: Array<(plot: PlotMockInstance) => void>; };
  select: { left: number; top: number; width: number; height: number; };
  scales: {
    x: { min: number | null; max: number | null; };
    y: { min: number | null; max: number | null; };
  };
  series: Array<Record<string, unknown>>;
  setData: ReturnType<typeof vi.fn>;
  addSeries: ReturnType<typeof vi.fn>;
  delSeries: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
}

const fields: PlotFieldOption[] = [
  { channelKey: 'hlog.accel.x', fieldKey: 'x', displayName: 'accel.x' },
  { channelKey: 'hlog.accel.y', fieldKey: 'y', displayName: 'accel.y' },
];

const messageOptions: PlotMessageOption[] = [{
  messageName: 'accel',
  displayName: 'accel',
  fields,
}];

const initialConfig: PlotChartConfig = {
  id: 'chart-1',
  selectedMessageName: 'accel',
  selectedChannelKeys: fields.map((field) => field.channelKey),
  xAxisChannelKey: '',
  height: 240,
  paused: true,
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

const indexedResponse: SessionPlotQueryResponse = {
  fullStartTimeUs: 1_000_000,
  fullEndTimeUs: 2_000_000,
  requestedStartTimeUs: 1_000_000,
  requestedEndTimeUs: 2_000_000,
  series: fields.map((field, index) => ({
    channelKey: field.channelKey,
    totalSampleCount: 2,
    visibleSampleCount: 2,
    returnedSampleCount: 2,
    exact: true,
    points: [
      { timestampUs: 1_000_000, value: index + 1 },
      { timestampUs: 2_000_000, value: index + 2 },
    ],
  })),
};

function Harness({
  initialSelectedChannelKeys = initialConfig.selectedChannelKeys,
}: {
  initialSelectedChannelKeys?: string[];
}) {
  const [config, setConfig] = useState(() => ({
    ...initialConfig,
    selectedChannelKeys: initialSelectedChannelKeys,
  }));
  return (
    <PlotChartPanel
      sessionId="hlog-test"
      config={config}
      messageOptions={messageOptions}
      sampleMap={{}}
      sessionStartedAtMs={0}
      timelineMode="source-relative"
      indexedSource
      onConfigChange={setConfig}
      onRemove={vi.fn()}
      clearEpoch={0}
    />
  );
}

describe('PlotChartPanel legend interactions', () => {
  beforeEach(() => {
    plotMocks.instances.length = 0;
    bridgeMocks.querySessionPlotData.mockResolvedValue(indexedResponse);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() { }
        disconnect() { }
      },
    );
  });

  it('hides one faceted series without losing the plot scales or recreating uPlot', async () => {
    render(<Harness />);
    await waitFor(() => {
      const instance = plotMocks.instances[0] as PlotMockInstance;
      expect(instance?.setData).toHaveBeenCalled();
    });

    const instance = plotMocks.instances[0] as PlotMockInstance;
    const originalYRange = { ...instance.scales.y };
    fireEvent.click(screen.getAllByTitle('Hide series')[0]);

    await waitFor(() => expect(instance.series[1].show).toBe(false));
    expect(instance.series[2].show).toBe(true);
    expect(instance.scales.x).toEqual({ min: 1, max: 2 });
    expect(instance.scales.y).toEqual(originalYRange);

    fireEvent.click(screen.getByTitle('Show series'));
    await waitFor(() => expect(instance.series[1].show).toBe(true));
    expect(instance.scales.y).toEqual(originalYRange);
    expect(plotMocks.instances).toHaveLength(1);
    expect(instance.destroy).not.toHaveBeenCalled();
  });

  it('removes a series inside the existing plot without another indexed query', async () => {
    render(<Harness />);
    await waitFor(() => expect(bridgeMocks.querySessionPlotData).toHaveBeenCalledTimes(1));

    const instance = plotMocks.instances[0] as PlotMockInstance;
    fireEvent.click(screen.getAllByTitle('Remove field')[0]);

    await waitFor(() => expect(screen.getAllByTitle('Remove field')).toHaveLength(1));
    expect(instance.delSeries).toHaveBeenCalled();
    expect(plotMocks.instances).toHaveLength(1);
    expect(instance.destroy).not.toHaveBeenCalled();
    expect(bridgeMocks.querySessionPlotData).toHaveBeenCalledTimes(1);
  });

  it('adds a second field atomically without recreating or crashing the plot', async () => {
    render(<Harness initialSelectedChannelKeys={[fields[0].channelKey]} />);
    await waitFor(() => expect(bridgeMocks.querySessionPlotData).toHaveBeenCalledTimes(1));

    const instance = plotMocks.instances[0] as PlotMockInstance;
    fireEvent.click(screen.getByRole('button', { name: 'accel.y' }));

    await waitFor(() => expect(instance.addSeries).toHaveBeenCalled());
    expect(instance.series).toHaveLength(3);
    expect(plotMocks.instances).toHaveLength(1);
    expect(instance.destroy).not.toHaveBeenCalled();
  });

  it('keeps field selection and selected series visible while advanced controls are collapsed', async () => {
    render(<Harness />);
    await waitFor(() => expect(bridgeMocks.querySessionPlotData).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'accel.x', pressed: true })).toBeTruthy();
    expect(screen.getAllByTitle('Hide series')).toHaveLength(2);
    expect(screen.queryByRole('combobox', { name: 'X axis' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove chart' })).toBeNull();
    expect(screen.getByRole('group', { name: 'Mouse drag mode' }).closest('[role="dialog"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom' }));
    expect(screen.getByRole('button', { name: 'Zoom', pressed: true })).toBeTruthy();

    const settings = screen.getByRole('button', { name: 'Chart settings' });
    fireEvent.click(settings);
    expect(screen.getByRole('dialog', { name: 'Chart settings' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'X axis' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'accel.x', pressed: true })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(settings);
    expect(screen.getAllByTitle('Hide series')).toHaveLength(2);
  });

  it('uses the selected decimal precision on both time and value axes', async () => {
    render(<Harness />);
    await waitFor(() => expect(bridgeMocks.querySessionPlotData).toHaveBeenCalled());
    const plot = plotMocks.instances[0] as PlotMockInstance;
    fireEvent.click(screen.getByRole('button', { name: 'Chart settings' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Decimals' }), { target: { value: '1' } });
    expect(plot.axes[0].values(plot, [1.234])).toEqual(['1.2s']);
    expect(plot.axes[1].values(plot, [1.234])).toEqual(['1.2']);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Decimals' }), { target: { value: '0' } });
    expect(plot.axes[0].values(plot, [1.234])).toEqual(['1s']);
  });
});

function MemoryChart({ sampleMap, paused = false, source = false, clearEpoch = 0, dragMode = 'pan', xAxisChannelKey = '' }: {
  sampleMap: ChannelSampleMap; paused?: boolean; source?: boolean; clearEpoch?: number; dragMode?: 'pan' | 'zoom'; xAxisChannelKey?: string;
}) {
  return <PlotChartPanel sessionId="memory" config={{ ...initialConfig, paused, dragMode, xAxisChannelKey }} messageOptions={messageOptions}
    sampleMap={sampleMap} sessionStartedAtMs={0}
    timelineMode={source ? 'source-relative' : 'runtime-relative'} indexedSource={false}
    onConfigChange={vi.fn()} onRemove={vi.fn()} clearEpoch={clearEpoch} />;
}
const memorySamples = (count: number) => Object.fromEntries(fields.map((field, series) => [field.channelKey,
ChannelSampleBuffer.from(Array.from({ length: count }, (_, i) => ({
  sessionId: 'memory',
  channelKey: field.channelKey, timestampMs: i * 1000, value: i + series
}))),
]));

describe('PlotChartPanel lifetime and data windows', () => {
  let callbacks: Map<number, FrameRequestCallback>;
  let frameId = 0;
  beforeEach(() => {
    callbacks = new Map();
    frameId = 0;
    plotMocks.instances.length = 0;
    bridgeMocks.querySessionPlotData.mockResolvedValue(indexedResponse);
    vi.stubGlobal('ResizeObserver', class { observe() { } disconnect() { } });
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { callbacks.set(++frameId, callback); return frameId; }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => callbacks.delete(id)));
  });
  const flushFrames = () => act(() => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    pending.forEach(callback => callback(1000));
  });

  it('renders the live window, freezes on pause, and exposes retained history on reset', () => {
    const before = memorySamples(100);
    const { rerender } = render(<MemoryChart sampleMap={before} />);
    const plot = plotMocks.instances[0] as PlotMockInstance;
    expect(plot.scales.x).toEqual({ min: 94, max: 99 });
    expect(plot.data[0].length).toBeLessThan(10);
    rerender(<MemoryChart sampleMap={before} paused />);
    const frozen = plot.data;
    rerender(<MemoryChart sampleMap={memorySamples(110)} paused />);
    expect(plot.data).toBe(frozen);
    fireEvent.click(screen.getByTitle('Reset view'));
    expect(plot.data[0]).toHaveLength(110);
    expect(plot.scales.x).toEqual({ min: 0, max: 109 });
  });

  it('zooms back to the beginning of retained data while live plotting has no new samples', () => {
    render(<MemoryChart sampleMap={memorySamples(100)} />);
    const plot = plotMocks.instances[0] as PlotMockInstance;
    plot.over.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      toJSON: () => ({}),
    });
    const wrapper = plot.over.parentElement!.parentElement!;
    fireEvent.wheel(wrapper, { deltaY: -100, clientX: 50, clientY: 50 });
    flushFrames();
    expect(plot.scales.x.max! - plot.scales.x.min!).toBeLessThan(5);
    for (let i = 0; i < 30; i++) fireEvent.wheel(wrapper, { deltaY: 100, clientX: 50, clientY: 50 });
    flushFrames();
    expect(plot.scales.x.min).toBe(0);
    expect(plot.data[0]).toHaveLength(100);
    expect(plot.data[0][0]).toBe(0);
  });

  it('resets a running plot to all retained data and keeps that span when following new samples', () => {
    const { rerender } = render(<MemoryChart sampleMap={memorySamples(100)} />);
    const plot = plotMocks.instances[0] as PlotMockInstance;
    fireEvent.click(screen.getByTitle('Reset view'));
    expect(plot.scales.x).toEqual({ min: 0, max: 99 });
    expect(plot.data[0]).toHaveLength(100);
    rerender(<MemoryChart sampleMap={memorySamples(110)} />);
    flushFrames();
    expect(plot.scales.x).toEqual({ min: 10, max: 109 });
  });

  it('anchors live box zoom to retained history, allows paused inspection, and resumes at the newest samples', async () => {
    const before = memorySamples(100);
    const { rerender } = render(<MemoryChart sampleMap={before} dragMode="zoom" />);
    const plot = plotMocks.instances[0] as PlotMockInstance;
    const select = async (left: number, width: number) => act(async () => {
      plot.select = { left, width, top: 0, height: 0 };
      plot.hooks.setSelect.forEach(hook => hook(plot));
    });
    await select(0, 20);
    expect(plot.scales.x).toEqual({ min: 79, max: 99 });

    rerender(<MemoryChart sampleMap={before} paused dragMode="zoom" />);
    const frozen = plot.data;
    const after = memorySamples(120);
    rerender(<MemoryChart sampleMap={after} paused dragMode="zoom" />);
    expect(plot.data).toBe(frozen);
    await select(5, 10);
    expect(plot.scales.x).toEqual({ min: 5, max: 15 });
    expect(plot.data[0][0]).toBe(4);
    expect(plot.data[0].at(-1)).toBe(16);

    rerender(<MemoryChart sampleMap={after} dragMode="zoom" />);
    flushFrames();
    expect(plot.scales.x).toEqual({ min: 109, max: 119 });
    expect(plot.data[0].at(-1)).toBe(119);
  });

  it('shows all retained file samples as parsing completes even when the chart starts paused', () => {
    const { rerender } = render(<MemoryChart sampleMap={memorySamples(10)} paused source />);
    const plot = plotMocks.instances[0] as PlotMockInstance;
    rerender(<MemoryChart sampleMap={memorySamples(1000)} paused source />);
    flushFrames();
    expect(plot.data[0]).toHaveLength(1000);
    expect(plot.scales.x).toEqual({ min: 0, max: 999 });
  });

  it('reuses loaded file data while zooming inside its range', () => {
    render(<MemoryChart sampleMap={memorySamples(1000)} paused source />);
    const plot = plotMocks.instances[0] as PlotMockInstance;
    plot.over.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100,
    } as DOMRect);
    const original = plot.data;
    const calls = plot.setData.mock.calls.length;
    const wrapper = plot.over.parentElement!.parentElement!;
    for (let index = 0; index < 10; index++) {
      fireEvent.wheel(wrapper, { deltaY: -100, clientX: 50, clientY: 50 });
      flushFrames();
    }
    expect(plot.scales.x.max! - plot.scales.x.min!).toBeLessThan(999);
    expect(plot.data).toBe(original);
    expect(plot.setData).toHaveBeenCalledTimes(calls);
  });

  it('keeps a reset custom X plot fitted to its full non-monotonic source as new samples arrive', () => {
    const samples = (xs: number[]) => Object.fromEntries(fields.map((field, series) => [field.channelKey,
    ChannelSampleBuffer.from(xs.map((x, index) => ({
      sessionId: 'memory', channelKey: field.channelKey, timestampMs: index * 1000, value: series === 0 ? x : index,
    }))),
    ]));
    const { rerender } = render(<MemoryChart sampleMap={samples([4, 1, 9, 3])} xAxisChannelKey={fields[0].channelKey} />);
    const plot = plotMocks.instances[0] as PlotMockInstance;
    fireEvent.click(screen.getByTitle('Reset view'));
    expect(plot.scales.x).toEqual({ min: 1, max: 9 });
    rerender(<MemoryChart sampleMap={samples([4, 1, 9, 3, 12])} xAxisChannelKey={fields[0].channelKey} />);
    flushFrames();
    expect(plot.scales.x).toEqual({ min: 1, max: 12 });
  });

  it('retains the paused snapshot through theme changes and cancels pending frames at teardown', () => {
    const { rerender, unmount } = render(<MemoryChart sampleMap={memorySamples(100)} />);
    rerender(<MemoryChart sampleMap={memorySamples(100)} paused />);
    rerender(<MemoryChart sampleMap={memorySamples(110)} paused />);
    act(() => window.dispatchEvent(new Event(THEME_CHANGE_EVENT)));
    const plot = plotMocks.instances.at(-1) as PlotMockInstance;
    expect(plot.data[0].at(-1)).toBe(99);
    rerender(<MemoryChart sampleMap={memorySamples(120)} />);
    expect(callbacks.size).toBe(1);
    unmount();
    expect(callbacks.size).toBe(0);
    expect(plot.destroy).toHaveBeenCalledTimes(1);
  });

  it('ignores an indexed response that resolves after the chart has unmounted', async () => {
    let finish!: (response: SessionPlotQueryResponse) => void;
    bridgeMocks.querySessionPlotData.mockReturnValue(new Promise<SessionPlotQueryResponse>(resolve => { finish = resolve; }));
    const { unmount } = render(<Harness />);
    flushFrames();
    const plot = plotMocks.instances[0] as PlotMockInstance;
    const calls = plot.setData.mock.calls.length;
    unmount();
    await act(async () => finish(indexedResponse));
    expect(plot.setData).toHaveBeenCalledTimes(calls);
    expect(plot.destroy).toHaveBeenCalledTimes(1);
  });

  it('refreshes an indexed chart during movement without restoring an older viewport', async () => {
    const summary = { ...indexedResponse, series: indexedResponse.series.map(series => ({ ...series, exact: false })) };
    bridgeMocks.querySessionPlotData.mockResolvedValue(summary);
    render(<Harness />);
    await act(async () => { flushFrames(); });
    const plot = plotMocks.instances[0] as PlotMockInstance;
    plot.over.getBoundingClientRect = () => ({
      left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100,
    } as DOMRect);
    let finish!: (response: SessionPlotQueryResponse) => void;
    bridgeMocks.querySessionPlotData.mockReturnValueOnce(new Promise<SessionPlotQueryResponse>(resolve => { finish = resolve; }));
    const wrapper = plot.over.parentElement!.parentElement!;
    fireEvent.wheel(wrapper, { deltaY: -100, clientX: 1.5, clientY: 50 });
    await act(async () => { flushFrames(); });
    await act(async () => { flushFrames(); });
    const calls = plot.setData.mock.calls.length;
    fireEvent.wheel(wrapper, { deltaY: -100, clientX: 1.5, clientY: 50 });
    flushFrames();
    const latestRange = { ...plot.scales.x };
    await act(async () => finish(structuredClone(summary)));
    expect(plot.setData.mock.calls.length).toBeGreaterThan(calls);
    expect(plot.scales.x).toEqual(latestRange);
    await act(async () => { flushFrames(); });
    expect(bridgeMocks.querySessionPlotData).toHaveBeenCalledTimes(3);
    expect(plot.scales.x).toEqual(latestRange);
  });
});
