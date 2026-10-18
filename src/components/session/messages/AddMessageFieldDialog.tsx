import { useState } from 'react';
import { displayFieldPath } from '../../../models/fieldNames';
import { EMPTY_PLOT_PANEL_UI_STATE } from '../../../store/session/defaults';
import { useSessionStore } from '../../../store/useSessionStore';
import Modal from '../../ui/Modal';
import { addMessageFieldToPlot, type MessagePlotRequest } from './messagePlot';

export default function AddMessageFieldDialog({ request, onClose }: { request: MessagePlotRequest; onClose: () => void; }) {
  const charts = useSessionStore(state => (state.plotUiBySession[request.message.sessionId] ?? EMPTY_PLOT_PANEL_UI_STATE).charts);
  const [error, setError] = useState<string | null>(null);
  const choose = (chartId?: string) => {
    try {
      addMessageFieldToPlot(request, chartId);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const buttonClass = 'w-full rounded border border-slate-700 px-3 py-2 text-left text-xs text-slate-200 hover:border-emerald-500 hover:bg-slate-800 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-500';
  return <Modal open title="Add field to chart" description={displayFieldPath(request.message, request.field.key)} onClose={onClose} widthClassName="w-[420px]">
    <div className="space-y-2 p-4">
      <p className="pb-1 text-xs text-slate-500">Time charts open around the displayed record, with plotting paused.</p>
      <button type="button" autoFocus onClick={() => choose()} className={buttonClass}>New chart</button>
      {charts.map((chart, index) => chart.dimension !== '3d' && <button type="button" key={chart.id} onClick={() => choose(chart.id)} className={buttonClass}>
        <span className="block truncate">{chart.title || `Chart ${index + 1}`}</span>
        <span className="mt-1 block text-2xs text-slate-500">
          {chart.selectedChannelKeys.length} {chart.selectedChannelKeys.length === 1 ? 'field' : 'fields'}{chart.selectedChannelKeys.includes(request.channel.channelKey) ? ' · Already added' : ''}
          {chart.xAxisChannelKey ? ' · Custom X, keeps current view' : ''}
        </span>
      </button>)}
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    </div>
  </Modal>;
}
