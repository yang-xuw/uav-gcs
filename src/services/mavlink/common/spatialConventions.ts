import type { PlotMessageOption } from '../../../models/plot';
import type { AttitudeReference, PositionReference } from '../../../models/spatialPlot';

export interface SpatialMessageConventions {
  position?: Pick<PositionReference, 'frame' | 'unit'>;
  attitude?: Pick<AttitudeReference, 'frame' | 'bodyFrame' | 'direction'>;
}

/** Only native MAVLink channels carry this contract; a similarly named raw-log topic does not. */
export function mavlinkSpatialConventions(message: PlotMessageOption | undefined): SpatialMessageConventions | null {
  if (!message) return null;
  const name = message.sourceMessageName ?? message.messageName;
  const native = Boolean(message.mavlinkSource) || message.fields.some(field =>
    field.channelKey.match(/(?:^|:)mavlink\.([A-Z][A-Z0-9_]*)(?:\/\d+\/\d+)?\./)?.[1] === name);
  if (!native) return null;
  if (name === 'LOCAL_POSITION_NED') return { position: { frame: 'ned', unit: 'm' } };
  if (['ATTITUDE', 'ATTITUDE_QUATERNION', 'ATTITUDE_TARGET'].includes(name)) {
    return { attitude: { frame: 'ned', bodyFrame: 'frd', direction: 'body-to-world' } };
  }
  // POSITION_TARGET_LOCAL_NED has a per-sample coordinate_frame; its name alone is insufficient.
  return null;
}
