import type { PlotMessageOption } from '../../../models/plot';
import type { AttitudeReference, PositionReference } from '../../../models/spatialPlot';

export interface SpatialMessageConventions {
  position?: Pick<PositionReference, 'frame' | 'unit'>;
  attitude?: Pick<AttitudeReference, 'frame' | 'bodyFrame' | 'direction'>;
}

/** A similarly named raw-log topic does not carry the native MAVLink contract. */
export function nativeMavlinkMessageName(message: PlotMessageOption | undefined): string | null {
  if (!message) return null;
  const name = message.sourceMessageName ?? message.messageName;
  const native = Boolean(message.mavlinkSource) || message.fields.some(field =>
    field.channelKey.match(/(?:^|:)mavlink\.([A-Z][A-Z0-9_]*)(?:\/\d+\/\d+)?\./)?.[1] === name);
  return native ? name : null;
}

export function mavlinkSpatialConventions(message: PlotMessageOption | undefined): SpatialMessageConventions | null {
  const name = nativeMavlinkMessageName(message);
  if (!name) return null;
  if (name === 'LOCAL_POSITION_NED') return { position: { frame: 'ned', unit: 'm' } };
  if (['ATTITUDE', 'ATTITUDE_QUATERNION', 'ATTITUDE_TARGET'].includes(name)) {
    return { attitude: { frame: 'ned', bodyFrame: 'frd', direction: 'body-to-world' } };
  }
  // POSITION_TARGET_LOCAL_NED has a per-sample coordinate_frame; its name alone is insufficient.
  return null;
}
