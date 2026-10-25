import { expect, it } from 'vitest';
import { controlTelemetry } from '@src/services/mavlink/common/controlTelemetry';
import { tuningTelemetryMessages } from '../../../fixtures/tuningTelemetry.generated';

it('keeps standard FRD/NED signs independently of the Hammer display convention', () => {
  const attitude = tuningTelemetryMessages.find(message => message.messageName === 'ATTITUDE')!;
  const values = new Map(controlTelemetry(attitude));
  expect(values.get('attitude')![1]).toBeCloseTo(-.2 * 180 / Math.PI, 5);
  expect(values.get('rate')![2]).toBeCloseTo(.5 * 180 / Math.PI, 5);
  const position = tuningTelemetryMessages.find(message => message.messageName === 'LOCAL_POSITION_NED')!;
  expect(new Map(controlTelemetry(position)).get('position')![2]).toBe(-3);
});
