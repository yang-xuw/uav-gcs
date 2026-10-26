import { expect, it } from 'vitest';
import { mavlinkSpatialConventions } from '@src/services/mavlink/common/spatialConventions';
import { inferAttitude } from '@src/components/session/plot3d/config';
import { spatialTelemetryMessages } from '../../../fixtures/spatialTelemetry';

it('recognizes standard decoded MAVLink attitudes, including the array form of ATTITUDE_TARGET', () => {
  for (const name of ['ATTITUDE', 'ATTITUDE_QUATERNION', 'ATTITUDE_TARGET']) {
    const message = spatialTelemetryMessages.find(message => message.messageName === name)!;
    expect(mavlinkSpatialConventions(message)?.attitude).toEqual({ frame: 'ned', bodyFrame: 'frd', direction: 'body-to-world' });
    const binding = inferAttitude(message);
    if (name === 'ATTITUDE') expect(binding).toMatchObject({ kind: 'euler', unit: 'rad' });
    else expect(binding).toMatchObject({ kind: 'quaternion', w: `mavlink.${name}.${name === 'ATTITUDE_TARGET' ? 'q_0' : 'q1'}`,
      z: `mavlink.${name}.${name === 'ATTITUDE_TARGET' ? 'q_3' : 'q4'}` });
  }
});

it('does not infer geography from a raw-log topic name or a variable-frame position target', () => {
  const message = spatialTelemetryMessages.find(message => message.messageName === 'ATTITUDE')!;
  expect(mavlinkSpatialConventions({ ...message, fields: message.fields.map(field => ({ ...field, channelKey: `hlog.${field.fieldKey}` })) })).toBeNull();
  expect(mavlinkSpatialConventions(spatialTelemetryMessages.find(message => message.messageName === 'LOCAL_POSITION_NED'))?.position).toEqual({ frame: 'ned', unit: 'm' });
  expect(mavlinkSpatialConventions(spatialTelemetryMessages.find(message => message.messageName === 'POSITION_TARGET_LOCAL_NED'))).toBeNull();
});
