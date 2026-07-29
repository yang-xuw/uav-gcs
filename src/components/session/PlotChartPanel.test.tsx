import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionPlotQueryResponse } from '../../services/SessionBridge';
import PlotChartPanel, {
  type PlotChartConfig,
  type PlotFieldOption,
  type PlotMessageOption,
} from './PlotChartPanel';

const bridgeMocks = vi.hoisted(() => ({
  querySessionPlotData: vi.fn(),
}));

const plotMocks = vi.hoisted(() => ({
  instances: [] as unknown[],
}));

vi.mock('../../services/SessionBridge', async () => {
  const actual = await vi.importActual<typeof import('../../services/SessionBridge')>(
    '../../services/SessionBridge',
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
        cursor?: { points?: { show?: unknown } };
      },
      data: unknown,
      target: HTMLElement,
    ) {
      this.width = options.width;
      this.height = options.height;
      this.mode = options.mode ?? 1;
      this.series = options.series.map((series) => ({ ...series, show: true }));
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

    setSeries = vi.fn((index: number, options: { show?: boolean }) => {
      if (options.show != null) this.series[index].show = options.show;
      if (this.mode === 2) {
        this.scales.x = { min: null, max: null };
        this.scales.y = { min: null, max: null };
      }
    });

    setScale = vi.fn((key: 'x' | 'y', range: { min: number; max: number }) => {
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
      (selection: { left: number; top: number; width: number; height: number }) => {
        this.select = selection;
      },
    );

    setCursor = vi.fn((cursor: { left: number; top: number }) => {
      this.cursor.left = cursor.left;
      this.cursor.top = cursor.top;
    });

    setSize = vi.fn((size: { width: number; height: number }) => {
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
  scales: {
    x: { min: number | null; max: number | null };
    y: { min: number | null; max: number | null };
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
      maxDataPoints={5_000}
      sessionStartedAtMs={0}
      timelineMode="source-relative"
      indexedHlog
      onConfigChange={setConfig}
      onRemove={vi.fn()}
      onMaxDataPointsChange={vi.fn()}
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
        observe() {}
        disconnect() {}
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
});
