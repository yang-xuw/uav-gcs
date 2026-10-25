import { Pause, Play, RotateCcw } from 'lucide-react';
import { useMemo } from 'react';
import 'uplot/dist/uPlot.min.css';
import './ResponseChart.css';
import type { ChannelSampleMap } from '../../../../../data/ChannelSampleBuffer';
import type { PlotChartConfig, PlotFieldOption } from '../../../../../models/plot';
import PlotTooltip from '../../../plot/PlotTooltip';
import { usePlotController } from '../../../plot/usePlotController';

export interface ResponseChartProps {
  sessionId: string; title: string; unit: string; frame: string; fields: PlotFieldOption[]; sampleMap: ChannelSampleMap;
  config: PlotChartConfig; onConfigChange: (config: PlotChartConfig) => void; startedAt: number; clearEpoch: number; live: boolean; now: number; timeouts: number[];
}
export default function ResponseChart({ sessionId, title, unit, frame, fields, sampleMap, config, onConfigChange, startedAt, clearEpoch, live, now, timeouts }: ResponseChartProps) {
  const input = useMemo(() => ({ sessionId, config, fields, sampleMap, sessionStartedAtMs: startedAt,
    timelineMode: 'runtime-relative' as const, clearEpoch }), [sessionId, config, fields, sampleMap, startedAt, clearEpoch]);
  const { wrapperRef, plotHostRef, controllerRef, cursorInfo, plotTheme } = usePlotController(input, onConfigChange);
  return <section className="mavlink-response-chart" aria-label={`${title} response chart`}>
    <header className="flex flex-wrap items-center gap-2 px-3 pt-3"><h4 className="text-xs font-medium">{title} <span className="ml-1 font-normal text-slate-500">{unit}</span></h4><span className="text-[10px] text-slate-500">{frame}</span><div className="flex-1" />
      <button type="button" className="mavlink-response-action" disabled={!live} aria-label={`${config.paused ? 'Resume' : 'Pause'} ${title} plotting`} title={!live ? 'Connect to resume' : config.paused ? 'Resume plotting' : 'Pause plotting'} onClick={() => onConfigChange({ ...config, paused: !config.paused })}>{config.paused ? <Play size={13} /> : <Pause size={13} />}</button>
      <button type="button" className="mavlink-response-action" aria-label={`Reset ${title} view`} title="Reset view" onClick={() => controllerRef.current?.resetZoom()}><RotateCcw size={13} /></button>
    </header>
    <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 pb-1 pt-2">{fields.map((field, index) => {
      const last = sampleMap[field.channelKey]?.at(-1);
      const status = !last ? 'Waiting' : !live ? 'Offline' : now - last.timestampMs > timeouts[index] ? 'Stale' : !Number.isFinite(last.value) ? 'Unavailable' : '';
      return <span key={field.channelKey} className="inline-flex items-center gap-1.5 text-2xs text-slate-400" title={field.fieldKey}>
        <span className="h-0.5 w-3 rounded" style={{ background: plotTheme.series[index] }} />{field.displayName}{status && <span className="text-slate-500">· {status}</span>}
      </span>;
    })}</div>
    <div ref={wrapperRef} className="relative min-w-0 w-full overflow-hidden" style={{ height: config.height }}><div ref={plotHostRef} /><PlotTooltip cursorInfo={cursorInfo} xAxisField={null} decimalPlaces={config.decimalPlaces} /></div>
  </section>;
}
