import type { PlotMessageOption } from '../../../models/plot';
import type { DesiredAttitudeReference, DesiredPositionReference } from '../../../models/spatialPlot';
import { useAppPreferencesStore } from '../../../store/useAppPreferencesStore';
import { mavlinkSpatialConventions } from '../../../services/mavlink/common/spatialConventions';
import { inferAttitude, inferPosition } from './config';
import { desiredMetadata } from './desired/config';
import { Choice, Fields } from './ReferenceControls';

const worldFrames = [['ned', 'NED · North / East / Down'], ['enu', 'XYZ / ENU · Z up']] as const;
const choices = (messages: PlotMessageOption[], selected?: string): [string, string][] => [['', 'None'],
  ...(selected && !messages.some(message => message.messageName === selected) ? [[selected, `Unavailable: ${selected}`] as [string, string]] : []),
  ...messages.map(message => [message.messageName, message.displayName] as [string, string])];

export function PositionReferenceSettings({ reference, messages, desired = false, onChange }: {
  reference: DesiredPositionReference | null; messages: PlotMessageOption[]; desired?: boolean;
  onChange: (reference: DesiredPositionReference | null) => void;
}) {
  const defaultFrame = useAppPreferencesStore(state => state.preferences.plot3DWorldFrame);
  const message = messages.find(message => message.messageName === reference?.messageName);
  const convention = reference?.validity?.kind === 'mavlink-position' ? { frame: 'ned' as const, unit: 'm' as const }
    : mavlinkSpatialConventions(message)?.position;
  const different = reference && convention && (reference.frame !== convention.frame || reference.unit !== convention.unit);
  const prefix = desired ? 'Desired ' : '';
  return <section className="space-y-2">
    {!desired && <h4 className="font-medium text-slate-100">Position reference</h4>}
    <Choice label={desired ? 'Desired position' : 'Position'} value={reference?.messageName ?? ''} choices={choices(messages, reference?.messageName)} onChange={name => {
      const message = messages.find(item => item.messageName === name);
      if (!message) { onChange(null); return; }
      const metadata = desired ? desiredMetadata(message, 'position') : {};
      const convention = metadata.validity?.kind === 'mavlink-position' ? { frame: 'ned' as const, unit: 'm' as const } : mavlinkSpatialConventions(message)?.position;
      onChange({ ...inferPosition(message), frame: reference?.frame ?? defaultFrame, ...convention, ...metadata });
    }} />
    {reference && <>
      <Fields prefix={desired ? 'Desired' : ''} fields={message?.fields ?? []} bindings={[
        ['x', 'X', reference.x], ['y', 'Y', reference.y], ['z', 'Z', reference.z],
      ]} onChange={(key, value) => onChange({ ...reference, [key]: value })} />
      <Choice label="Position axes" ariaLabel={`${prefix}Position axes`} value={reference.frame} choices={worldFrames}
        title="Coordinate axes of the selected position data, before display conversion."
        onChange={frame => onChange({ ...reference, frame: frame as 'ned' | 'enu' })} />
      <Choice label="Length unit" ariaLabel={`${prefix}Length unit`} value={reference.unit} choices={[["m", "Metres (m)"], ["cm", "Centimetres (cm)"], ["mm", "Millimetres (mm)"]]}
        onChange={unit => onChange({ ...reference, unit: unit as 'm' | 'cm' | 'mm' })} />
      {different && <button type="button" className="text-emerald-400 hover:underline" onClick={() => onChange({ ...reference, ...convention })}>Use MAVLink position convention</button>}
    </>}
  </section>;
}

export function AttitudeReferenceSettings({ reference, messages, desired = false, onChange }: {
  reference: DesiredAttitudeReference | null; messages: PlotMessageOption[]; desired?: boolean;
  onChange: (reference: DesiredAttitudeReference | null) => void;
}) {
  const preferences = useAppPreferencesStore(state => state.preferences);
  const message = messages.find(message => message.messageName === reference?.messageName);
  const convention = mavlinkSpatialConventions(message)?.attitude;
  const different = reference && convention && (reference.frame !== convention.frame || reference.bodyFrame !== convention.bodyFrame
    || reference.direction !== convention.direction || reference.kind === 'euler' && reference.unit !== 'rad');
  const prefix = desired ? 'Desired ' : '';
  const changeKind = (kind: string) => {
    if (!reference || !message || (kind !== 'euler' && kind !== 'quaternion')) return;
    onChange({ ...inferAttitude(message, kind), frame: reference.frame, bodyFrame: reference.bodyFrame, direction: reference.direction,
      ...(desired ? desiredMetadata(message, 'attitude') : {}) });
  };
  return <section className="space-y-2">
    {!desired && <h4 className="font-medium text-slate-100">Attitude reference</h4>}
    <Choice label={desired ? 'Desired attitude' : 'Attitude'} value={reference?.messageName ?? ''} choices={choices(messages, reference?.messageName)} onChange={name => {
      const message = messages.find(item => item.messageName === name);
      if (!message) { onChange(null); return; }
      onChange({ ...inferAttitude(message), frame: reference?.frame ?? preferences.plot3DWorldFrame,
        bodyFrame: reference?.bodyFrame ?? preferences.plot3DBodyFrame, direction: reference?.direction ?? preferences.plot3DRotationDirection,
        ...mavlinkSpatialConventions(message)?.attitude, ...(desired ? desiredMetadata(message, 'attitude') : {}) });
    }} />
    {reference && <>
      <Choice label="Format" ariaLabel={`${prefix}Format`} value={reference.kind} choices={[["euler", "Euler · Roll / Pitch / Yaw (ZYX)"], ["quaternion", "Quaternion · W / X / Y / Z"]]} onChange={changeKind}
        title="Euler: intrinsic ZYX, Rz(yaw) Ry(pitch) Rx(roll). Quaternion: Hamilton WXYZ." />
      <Fields prefix={desired ? 'Desired' : ''} fields={message?.fields ?? []} bindings={reference.kind === 'euler'
        ? [['roll', 'Roll', reference.roll], ['pitch', 'Pitch', reference.pitch], ['yaw', 'Yaw', reference.yaw]]
        : [['w', 'Qw', reference.w], ['x', 'Qx', reference.x], ['y', 'Qy', reference.y], ['z', 'Qz', reference.z]]}
        onChange={(key, value) => onChange({ ...reference, [key]: value })} />
      {reference.kind === 'euler' && <Choice label="Angle unit" ariaLabel={`${prefix}Angle unit`} value={reference.unit} choices={[["rad", "Radians"], ["deg", "Degrees"]]}
        onChange={unit => onChange({ ...reference, unit: unit as 'rad' | 'deg' })} />}
      <Choice label="World axes" ariaLabel={`${prefix}World axes`} value={reference.frame} choices={worldFrames}
        title="World reference axes used by the source attitude. The scene displays ENU."
        onChange={frame => onChange({ ...reference, frame: frame as 'ned' | 'enu' })} />
      <Choice label="Body axes" ariaLabel={`${prefix}Body axes`} value={reference.bodyFrame} choices={[["frd", "FRD · Forward / Right / Down"], ["flu", "FLU · Forward / Left / Up"]]}
        title="Body axes used by the source attitude. Model geometry and body arrows use FLU."
        onChange={bodyFrame => onChange({ ...reference, bodyFrame: bodyFrame as 'frd' | 'flu' })} />
      <Choice label="Rotation" ariaLabel={`${prefix}Rotation`} value={reference.direction} choices={[["body-to-world", "Body → World"], ["world-to-body", "World → Body"]]}
        title="Body → World means v_world = R · v_body. World → Body uses the inverse rotation."
        onChange={direction => onChange({ ...reference, direction: direction as 'body-to-world' | 'world-to-body' })} />
      {different && <button type="button" className="text-emerald-400 hover:underline" onClick={() => onChange(reference.kind === 'euler'
        ? { ...reference, ...convention, unit: 'rad' } : { ...reference, ...convention })}>Use MAVLink attitude convention</button>}
    </>}
  </section>;
}
