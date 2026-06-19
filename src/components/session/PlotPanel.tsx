import { useCallback, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  EMPTY_CHANNEL_DESCRIPTORS,
  EMPTY_CHANNEL_SAMPLES,
  useSessionStore,
  selectActiveCapabilities,
  selectActiveStatus,
} from '../../store/useSessionStore';
import PlotChartPanel, { type PlotChartConfig } from './PlotChartPanel';
import type { ChannelDescriptor, ChannelSample } from '../../services/SessionBridge';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeId() {
  return `pc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

function defaultConfig(): PlotChartConfig {
  return {
    id: makeId(),
    selectedChannelKeys: [],
    height: 240,
    paused: false,
    dragMode: 'pan',
    yMode: 'auto',
    fixedYRange: null,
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
  const caps = useSessionStore(selectActiveCapabilities);
  const status = useSessionStore(selectActiveStatus);
  const descriptors = useSessionStore(
    (s) => s.channelDescriptorsBySession[sessionId] ?? EMPTY_CHANNEL_DESCRIPTORS,
  );
  const sampleMap = useSessionStore(
    (s) => s.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES,
  );
  const startedAt = useSessionStore((s) => s.sessionStartedAtMsById[sessionId] ?? 0);
  const clearChannelSamples = useSessionStore((s) => s.clearChannelSamples);
  const config = useSessionStore((s) => s.sessionsById[sessionId]);

  const timelineMode =
    config?.transport.kind === 'file' ? 'source-relative' : 'runtime-relative';

  const [charts, setCharts] = useState<PlotChartConfig[]>([]);
  const [clearEpoch, setClearEpoch] = useState(0);

  const availableChannels = buildAvailableChannels(descriptors, sampleMap);
  const unsupported = caps === null || !caps.numericChannels;
  const isLive = status === 'connected' || status === 'ready';

  const handleAddChart = useCallback(() => {
    setCharts((prev) => [...prev, defaultConfig()]);
  }, []);

  const handleConfigChange = useCallback((id: string, next: PlotChartConfig) => {
    setCharts((prev) => prev.map((c) => (c.id === id ? next : c)));
  }, []);

  const handleRemove = useCallback((id: string) => {
    setCharts((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const handleClear = useCallback(() => {
    clearChannelSamples(sessionId);
    setClearEpoch((e) => e + 1);
  }, [sessionId, clearChannelSamples]);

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

    return (
      <div className="flex-1 overflow-y-auto [&::-webkit-scrollbar]:hidden">
        {charts.map((cfg) => (
          <PlotChartPanel
            key={cfg.id}
            sessionId={sessionId}
            config={cfg}
            availableChannels={availableChannels}
            sampleMap={sampleMap}
            sessionStartedAtMs={startedAt}
            onConfigChange={(next) => handleConfigChange(cfg.id, next)}
            onRemove={() => handleRemove(cfg.id)}
            timelineMode={timelineMode}
            clearEpoch={clearEpoch}
          />
        ))}
      </div>
    );
  };

  return (
    <div className="flex flex-col h-full bg-slate-950">
      {/* Toolbar */}
      <div className="flex items-center gap-3 px-3 py-1.5 bg-slate-900 border-b border-slate-800 text-xs">
        <span className="text-slate-500 tabular-nums">
          {availableChannels.length} channels / {charts.length} charts
        </span>

        <div className="flex-1" />

        <button
          onClick={handleAddChart}
          disabled={unsupported}
          className="flex items-center gap-1 px-2 py-0.5 text-[10px] bg-emerald-800 hover:bg-emerald-700 disabled:bg-slate-700 disabled:text-slate-500 text-emerald-200 rounded transition-colors"
        >
          <Plus size={12} /> Add Chart
        </button>

        <button
          onClick={handleClear}
          className="px-2 py-0.5 text-[10px] text-slate-500 hover:text-red-400 transition-colors"
        >
          Clear Data
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-hidden flex flex-col">{renderContent()}</div>
    </div>
  );
}
