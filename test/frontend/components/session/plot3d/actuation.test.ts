import { expect, it } from 'vitest';
import { ChannelSampleBuffer } from '@src/data/ChannelSampleBuffer';
import { buildMessageOptions } from '@src/components/session/plot/channelOptions';
import { defaultActuationConfig, geometryMatchesTargets, inferMotorCommand, inferServoCommand, inferVectorCommand } from '@src/components/session/plot3d/actuation/config';
import { ActuationDataBuilder, CommandTrack, sampleActuation } from '@src/components/session/plot3d/actuation/data';
import { fromSamples } from '@src/components/session/plot3d/frames';
import { hammerTelemetryChannels, hammerTelemetrySamples } from '../../../fixtures/hammerTelemetry.generated';

function telemetry() {
  const messages = buildMessageOptions(hammerTelemetryChannels, {});
  const message = (name: string) => messages.find(message => message.sourceMessageName === name)!;
  const config = {
    ...defaultActuationConfig(),
    thrust: inferVectorCommand(message('HAMMER_THRUST_TORQUE_SETPOINT'), 'thrust'),
    torque: inferVectorCommand(message('HAMMER_THRUST_TORQUE_SETPOINT'), 'torque'),
    motors: inferMotorCommand(message('HAMMER_MOTOR_SETPOINT')),
    servos: inferServoCommand(message('HAMMER_SERVO_SETPOINT')),
  };
  const sources = new Map(hammerTelemetrySamples.map(sample => [sample.channelKey, fromSamples(ChannelSampleBuffer.from([sample]), 0)]));
  const data = new ActuationDataBuilder().update(config, sources);
  return { config, sources, data, messages };
}

it('uses native decoded channels, logical counts and wire units without inventing physical force or torque', () => {
  const { config, data, messages } = telemetry();
  expect(messages).toHaveLength(3);
  expect(messages[0].mavlinkSource).toMatchObject({ peerId: 'device', systemId: 7, componentId: 2 });
  const frame = sampleActuation(config, data, 100.002);
  expect(frame.thrust![2]).toBeCloseTo(.6);
  expect(frame.torque).toEqual([2.5, 3, -.25]);
  expect(frame.motors).toEqual({ values: [.25, .5, .75], unit: 'normalized' });
  expect(frame.servos).toEqual([.5, -.25]);
  expect(sampleActuation(config, data, 99).thrust).toBeNull();
  expect(sampleActuation(config, data, 100.002, 102).motors).toBeNull();
  expect(sampleActuation(config, data, 100.001).motors?.values).toHaveLength(3);
});

it('makes repeated cached source timestamps stale and accepts clock rollover or restart as a new sample', () => {
  const times = [0, .1, .6, .7, .8];
  const scalar = (values: number[]) => ({ identity: values, length: values.length, at: (index: number) => ({ time: times[index], value: values[index] }) });
  const track = new CommandTrack(2, 1).update([scalar([1, 9, 9, 2, 3]), scalar([4294967295, 4294967295, 4294967295, 1, 0])]);
  expect(track.sample(.1)?.[0]).toBe(1);
  expect(track.sample(.6)).toBeNull();
  expect(track.sample(.7)?.[0]).toBe(2);
  expect(track.sample(.8)?.[0]).toBe(3);
});

it('retains RPM as RPM and rejects unknown units, invalid counts and out-of-range normalized targets', () => {
  const { config, sources } = telemetry();
  const replace = (key: string, value: number) => sources.set(key, fromSamples(ChannelSampleBuffer.from([{ sessionId: 'telemetry', channelKey: key, timestampMs: 100001, value }]), 0));
  replace(config.motors.unitField, 1);
  replace(config.motors.fields[0], 2400);
  let data = new ActuationDataBuilder().update(config, sources);
  expect(sampleActuation(config, data, 100.002).motors).toEqual({ unit: 'rpm', values: [2400, .5, .75] });
  for (const unit of [0, 2]) {
    replace(config.motors.unitField, unit);
    data = new ActuationDataBuilder().update(config, sources);
    expect(sampleActuation(config, data, 100.002).motors).toBeNull();
  }
  replace(config.motors.unitField, 1);
  replace(config.motors.count, 17);
  expect(sampleActuation(config, new ActuationDataBuilder().update(config, sources), 100.002).motors).toBeNull();
});

it('keeps a joint angle sign while converting explicit FLU vectors and degree-valued servo logs', () => {
  const { config, data } = telemetry();
  const frame = sampleActuation({ ...config, thrust: { ...config.thrust, bodyFrame: 'flu' }, servos: { ...config.servos, unit: 'deg' } }, data, 100.002);
  expect(frame.thrust![2]).toBeCloseTo(-.6);
  expect(frame.servos![1]).toBeCloseTo(-.25 * Math.PI / 180);
});

it('keeps two logical sources in separate groups and does not reuse a model captured from another source', () => {
  const { config, messages } = telemetry();
  const other = hammerTelemetryChannels.map(channel => ({ ...channel, channelKey: channel.channelKey.replace('/7/2.', '/8/2.'), tags: ['mavlink-source:8/2'] }));
  const options = buildMessageOptions([...hammerTelemetryChannels, ...other], {});
  expect(options).toHaveLength(6);
  const otherMotor = options.find(message => message.sourceMessageName === 'HAMMER_MOTOR_SETPOINT' && message.mavlinkSource?.systemId === 8)!;
  const selected = { ...config, model: 'actuator' as const, geometry: { label: 'Device 7', capturedAt: '', metadataHash: null,
    source: messages[0].mavlinkSource, geometry: { motors: [], servoCount: 0 } } };
  expect(geometryMatchesTargets(selected, options)).toBe(true);
  expect(geometryMatchesTargets({ ...selected, motors: inferMotorCommand(otherMotor) }, options)).toBe(false);
});
