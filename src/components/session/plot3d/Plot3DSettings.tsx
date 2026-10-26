import type { PlotDimension, PlotMessageOption } from '../../../models/plot';
import type { SpatialPlotConfig } from '../../../models/spatialPlot';
import PlotDimensionControl from '../plot/PlotDimensionControl';
import ActuationSettings from './actuation/ActuationSettings';
import { AttitudeReferenceSettings, PositionReferenceSettings } from './PoseReferenceSettings';

export default function Plot3DSettings({ sessionId, config, messages, onChange, onDimensionChange }: {
  sessionId: string; config: SpatialPlotConfig; messages: PlotMessageOption[]; onChange: (next: SpatialPlotConfig) => void;
  onDimensionChange: (dimension: PlotDimension) => void;
}) {
  const desired = config.desired ?? { position: null, attitude: null };
  return <div className="space-y-2.5 p-3 text-xs text-slate-300">
    <div className="font-semibold text-slate-100">Chart settings</div>
    <PlotDimensionControl value="3d" onChange={onDimensionChange} />
    <div className="border-t border-slate-800 pt-2"><PositionReferenceSettings reference={config.position} messages={messages}
      onChange={position => onChange({ ...config, position, camera: null })} /></div>
    <div className="border-t border-slate-800 pt-2"><AttitudeReferenceSettings reference={config.attitude} messages={messages}
      onChange={attitude => onChange({ ...config, attitude })} /></div>
    <details className="border-t border-slate-800 pt-2">
      <summary className="cursor-pointer font-medium text-amber-400">Desired pose</summary>
      <div className="space-y-3 pt-2">
        <PositionReferenceSettings desired reference={desired.position} messages={messages}
          onChange={position => onChange({ ...config, desired: { ...desired, position } })} />
        <AttitudeReferenceSettings desired reference={desired.attitude} messages={messages}
          onChange={attitude => onChange({ ...config, desired: { ...desired, attitude } })} />
      </div>
    </details>
    <ActuationSettings sessionId={sessionId} config={config.actuation} messages={messages} onChange={actuation => onChange({ ...config, actuation })} />
  </div>;
}
