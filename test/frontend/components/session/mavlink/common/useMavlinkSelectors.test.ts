import { deriveMavlinkFlightState } from '@src/components/session/mavlink/common/useMavlinkSelectors';
import type { ChannelSample } from '@src/models/session';
import type { DecodedMessageGroup } from '@src/store/session/types';
import { describe, expect, it } from 'vitest';

function sample(channelKey: string, value: number, timestampMs = 1_000): ChannelSample {
  return {
    sessionId: 'session-1',
    channelKey,
    timestampMs,
    value,
  };
}

function heartbeat(
  baseMode: number | string,
  customMode: number | string,
): DecodedMessageGroup {
  return {
    messageKey: 'HEARTBEAT/1/1',
    messageName: 'HEARTBEAT',
    count: 1,
    lastSeenMs: 2_000,
    recentTimestamps: [2_000],
    lastMessage: {
      sessionId: 'session-1',
      messageKey: 'HEARTBEAT/1/1',
      messageName: 'HEARTBEAT',
      timestampMs: 2_000,
      fields: [
        typeof baseMode === 'number'
          ? { kind: 'number', key: 'base_mode', value: baseMode }
          : { kind: 'string', key: 'base_mode', value: baseMode },
        typeof customMode === 'number'
          ? { kind: 'number', key: 'custom_mode', value: customMode }
          : { kind: 'string', key: 'custom_mode', value: customMode },
      ],
    },
  };
}

describe('MAVLink flight state derivation', () => {
  it('keeps unavailable telemetry distinct from real zero values', () => {
    const flight = deriveMavlinkFlightState({}, {});

    expect(flight).toMatchObject({
      roll: null,
      pitch: null,
      batteryPercent: null,
      gpsSatellites: null,
      armed: null,
      flightMode: null,
      heading: null,
      lat: null,
      lon: null,
    });
  });

  it('converts core MAVLink units and derives the preferred heading', () => {
    const samples = {
      'mavlink.ATTITUDE.roll': [sample('mavlink.ATTITUDE.roll', Math.PI / 2)],
      'mavlink.ATTITUDE.pitch': [sample('mavlink.ATTITUDE.pitch', -Math.PI / 4)],
      'mavlink.ATTITUDE.yaw': [sample('mavlink.ATTITUDE.yaw', -89.8765 * Math.PI / 180)],
      'mavlink.GLOBAL_POSITION_INT.hdg': [sample('mavlink.GLOBAL_POSITION_INT.hdg', 27_012)],
      'mavlink.GLOBAL_POSITION_INT.lat': [
        sample('mavlink.GLOBAL_POSITION_INT.lat', 306_586_000),
      ],
      'mavlink.GLOBAL_POSITION_INT.lon': [
        sample('mavlink.GLOBAL_POSITION_INT.lon', 1_040_648_000),
      ],
      'mavlink.VFR_HUD.heading': [sample('mavlink.VFR_HUD.heading', 275)],
      'mavlink.SYS_STATUS.voltage_battery': [
        sample('mavlink.SYS_STATUS.voltage_battery', 16_800),
      ],
      'mavlink.SYS_STATUS.current_battery': [
        sample('mavlink.SYS_STATUS.current_battery', 325),
      ],
    };

    const flight = deriveMavlinkFlightState(samples, {});

    expect(flight.roll).toBeCloseTo(90);
    expect(flight.pitch).toBeCloseTo(-45);
    expect(flight.heading).toBeCloseTo(270.1235, 4);
    expect(flight.batteryVoltage).toBe(16.8);
    expect(flight.batteryCurrent).toBe(3.25);
    expect(flight.lat).toBeCloseTo(30.6586);
    expect(flight.lon).toBeCloseTo(104.0648);
  });

  it('reads GPS enum names from decoded messages as well as numeric channel values', () => {
    const gps = heartbeat(0, 0);
    gps.messageName = gps.lastMessage.messageName = 'GPS_RAW_INT';
    gps.lastMessage.fields = [{ kind: 'string', key: 'fix_type', value: 'GPS_FIX_TYPE_RTK_FIXED' }];
    const staleSamples = { 'mavlink.GPS_RAW_INT.fix_type': [sample('mavlink.GPS_RAW_INT.fix_type', 1)] };
    expect(deriveMavlinkFlightState(staleSamples, { gps }).gpsFixType).toBe(6);
    gps.lastMessage.fields = [{ kind: 'number', key: 'fix_type', value: 3 }];
    expect(deriveMavlinkFlightState({}, { gps }).gpsFixType).toBe(3);
  });

  it('uses heartbeat bitmasks and ignores MAVLink unknown sentinels', () => {
    const samples = {
      'mavlink.SYS_STATUS.battery_remaining': [
        sample('mavlink.SYS_STATUS.battery_remaining', 54),
      ],
      'mavlink.SYS_STATUS.voltage_battery': [
        sample('mavlink.SYS_STATUS.voltage_battery', 65_535),
      ],
      'mavlink.GPS_RAW_INT.satellites_visible': [
        sample('mavlink.GPS_RAW_INT.satellites_visible', 255),
      ],
      'mavlink.GLOBAL_POSITION_INT.hdg': [
        sample('mavlink.GLOBAL_POSITION_INT.hdg', 9_050),
      ],
      'mavlink.VFR_HUD.heading': [sample('mavlink.VFR_HUD.heading', 90)],
    };

    const flight = deriveMavlinkFlightState(samples, {
      heartbeat: heartbeat(128, 4),
    });

    expect(flight.armed).toBe(true);
    expect(flight.flightMode).toBe('4');
    expect(flight.heartbeatLastSeenMs).toBe(2_000);
    expect(flight.batteryPercent).toBe(54);
    expect(flight.batteryVoltage).toBeNull();
    expect(flight.gpsSatellites).toBeNull();
    expect(flight.heading).toBe(90.5);

    expect(deriveMavlinkFlightState({
      'mavlink.ATTITUDE.yaw': [sample('mavlink.ATTITUDE.yaw', NaN)],
      'mavlink.GLOBAL_POSITION_INT.hdg': [sample('mavlink.GLOBAL_POSITION_INT.hdg', 65_535)],
      'mavlink.VFR_HUD.heading': [sample('mavlink.VFR_HUD.heading', 90)],
    }, {}).heading).toBe(90);
  });
});
