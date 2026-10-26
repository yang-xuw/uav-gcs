import type { PlotDimension, PlotMessageOption } from '../../../models/plot';
import type { AttitudeReference, SpatialPlotConfig } from '../../../models/spatialPlot';
import { useAppPreferencesStore } from '../../../store/useAppPreferencesStore';
import { mavlinkSpatialConventions } from '../../../services/mavlink/common/spatialConventions';
import PlotDimensionControl from '../plot/PlotDimensionControl';
import { inferAttitude, inferPosition } from './config';
import { Choice, Fields } from './ReferenceControls';
import ActuationSettings from './actuation/ActuationSettings';

const worldFrames = [['ned', 'NED · North / East / Down'], ['enu', 'XYZ / ENU · Z up']] as const;

export default function Plot3DSettings({ sessionId, config, messages, onChange, onDimensionChange }: {
  sessionId: string; config: SpatialPlotConfig; messages: PlotMessageOption[]; onChange: (next: SpatialPlotConfig) => void;
  onDimensionChange: (dimension: PlotDimension) => void;
}) {
  const defaultWorldFrame = useAppPreferencesStore(state => state.preferences.plot3DWorldFrame);
  const defaultBodyFrame = useAppPreferencesStore(state => state.preferences.plot3DBodyFrame);
  const defaultRotationDirection = useAppPreferencesStore(state => state.preferences.plot3DRotationDirection);
  const { position, attitude } = config;
  const positionMessage = messages.find(message => message.messageName === position?.messageName);
  const attitudeMessage = messages.find(message => message.messageName === attitude?.messageName);
  const positionConvention = mavlinkSpatialConventions(positionMessage)?.position;
  const attitudeConvention = mavlinkSpatialConventions(attitudeMessage)?.attitude;
  const differentPosition = position && positionConvention && (position.frame !== positionConvention.frame || position.unit !== positionConvention.unit);
  const differentAttitude = attitude && attitudeConvention && (attitude.frame !== attitudeConvention.frame
    || attitude.bodyFrame !== attitudeConvention.bodyFrame || attitude.direction !== attitudeConvention.direction
    || attitude.kind === 'euler' && attitude.unit !== 'rad');
  const messageChoices = (selected?: string): [string, string][] => [['', 'None'],
    ...(selected && !messages.some(message => message.messageName === selected) ? [[selected, `Unavailable: ${selected}`] as [string, string]] : []),
    ...messages.map(message => [message.messageName, message.displayName] as [string, string])];
  const updateAttitude = (next: AttitudeReference) => onChange({ ...config, attitude: next });
  const changeKind = (kind: string) => {
    if (!attitude || !attitudeMessage || (kind !== 'euler' && kind !== 'quaternion')) return;
    updateAttitude({ ...inferAttitude(attitudeMessage, kind), frame: attitude.frame, bodyFrame: attitude.bodyFrame, direction: attitude.direction });
  };
  return <div className="space-y-2.5 p-3 text-xs text-slate-300">
    <div className="font-semibold text-slate-100">Chart settings</div>
    <PlotDimensionControl value="3d" onChange={onDimensionChange} />
    <section className="space-y-2 border-t border-slate-800 pt-2">
      <h4 className="font-medium text-slate-100">Position reference</h4>
      <Choice label="Position" value={position?.messageName ?? ''} choices={messageChoices(position?.messageName)} onChange={name => {
        const message = messages.find(item => item.messageName === name);
        const next = message ? { ...inferPosition(message), frame: position?.frame ?? defaultWorldFrame,
          ...mavlinkSpatialConventions(message)?.position } : null;
        onChange({ ...config, position: next, camera: null, timeSeconds: null });
      }} />
      {position && <>
        <Fields fields={positionMessage?.fields ?? []} bindings={[
          ['x', 'X', position.x], ['y', 'Y', position.y], ['z', 'Z', position.z],
        ]} onChange={(key, value) => onChange({ ...config, position: { ...position, [key]: value }, camera: null, timeSeconds: null })} />
        <Choice label="Position axes" value={position.frame} choices={worldFrames}
          title="Coordinate axes of the selected position data, before display conversion."
          onChange={frame => onChange({ ...config, position: { ...position, frame: frame as 'ned' | 'enu' }, camera: null })} />
        <Choice label="Length unit" value={position.unit} choices={[["m", "Metres (m)"], ["cm", "Centimetres (cm)"], ["mm", "Millimetres (mm)"]]}
          onChange={unit => onChange({ ...config, position: { ...position, unit: unit as 'm' | 'cm' | 'mm' }, camera: null })} />
        {differentPosition && <button type="button" className="text-emerald-400 hover:underline"
          onClick={() => onChange({ ...config, position: { ...position, ...positionConvention }, camera: null })}>Use MAVLink position convention</button>}
      </>}
    </section>
    <section className="space-y-2 border-t border-slate-800 pt-2">
      <h4 className="font-medium text-slate-100">Attitude reference</h4>
      <Choice label="Attitude" value={attitude?.messageName ?? ''} choices={messageChoices(attitude?.messageName)} onChange={name => {
        const message = messages.find(item => item.messageName === name);
        const next = message ? {
          ...inferAttitude(message),
          frame: attitude?.frame ?? defaultWorldFrame,
          bodyFrame: attitude?.bodyFrame ?? defaultBodyFrame,
          direction: attitude?.direction ?? defaultRotationDirection,
          ...mavlinkSpatialConventions(message)?.attitude,
        } : null;
        onChange({ ...config, attitude: next, timeSeconds: null });
      }} />
      {attitude && <>
        <Choice label="Format" value={attitude.kind} choices={[["euler", "Euler · Roll / Pitch / Yaw (ZYX)"], ["quaternion", "Quaternion · W / X / Y / Z"]]} onChange={changeKind}
          title="Euler: intrinsic ZYX, Rz(yaw) Ry(pitch) Rx(roll). Quaternion: Hamilton WXYZ." />
        <Fields fields={attitudeMessage?.fields ?? []} bindings={attitude.kind === 'euler'
          ? [['roll', 'Roll', attitude.roll], ['pitch', 'Pitch', attitude.pitch], ['yaw', 'Yaw', attitude.yaw]]
          : [['w', 'Qw', attitude.w], ['x', 'Qx', attitude.x], ['y', 'Qy', attitude.y], ['z', 'Qz', attitude.z]]}
          onChange={(key, value) => updateAttitude({ ...attitude, [key]: value })} />
        {attitude.kind === 'euler' && <Choice label="Angle unit" value={attitude.unit} choices={[["rad", "Radians"], ["deg", "Degrees"]]}
          onChange={unit => updateAttitude({ ...attitude, unit: unit as 'rad' | 'deg' })} />}
        <Choice label="World axes" value={attitude.frame} choices={worldFrames}
          title="World reference axes used by the source attitude. The scene displays ENU."
          onChange={frame => updateAttitude({ ...attitude, frame: frame as 'ned' | 'enu' })} />
        <Choice label="Body axes" value={attitude.bodyFrame} choices={[["frd", "FRD · Forward / Right / Down"], ["flu", "FLU · Forward / Left / Up"]]}
          title="Body axes used by the source attitude. Model geometry and body arrows use FLU."
          onChange={bodyFrame => updateAttitude({ ...attitude, bodyFrame: bodyFrame as 'frd' | 'flu' })} />
        <Choice label="Rotation" value={attitude.direction} choices={[["body-to-world", "Body → World"], ["world-to-body", "World → Body"]]}
          title="Body → World means v_world = R · v_body. World → Body uses the inverse rotation."
          onChange={direction => updateAttitude({ ...attitude, direction: direction as 'body-to-world' | 'world-to-body' })} />
        {differentAttitude && <button type="button" className="text-emerald-400 hover:underline"
          onClick={() => updateAttitude(attitude.kind === 'euler' ? { ...attitude, ...attitudeConvention, unit: 'rad' }
            : { ...attitude, ...attitudeConvention })}>Use MAVLink attitude convention</button>}
      </>}
    </section>
    <ActuationSettings sessionId={sessionId} config={config.actuation} messages={messages} onChange={actuation => onChange({ ...config, actuation })} />
  </div>;
}
