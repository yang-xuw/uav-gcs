import { useMemo } from 'react';
import type { ChannelSampleMap } from '../../../../data/ChannelSampleBuffer';
import { EMPTY_CHANNEL_SAMPLES, EMPTY_DECODED_GROUPS } from '../../../../store/session/defaults';
import { filterChannelSamplesByPeer, filterDecodedGroupsByPeer } from '../../../../store/session/peerFilters';
import type { DecodedMessageGroup } from '../../../../store/session/types';
import { useSessionStore } from '../../../../store/useSessionStore';
import { gpsFixType, normalizeHeading } from './flight/format';

function latestChannelValue(
  sampleMap: ChannelSampleMap,
  key: string,
): number | null {
  const samples = sampleMap[key];
  if (!samples || samples.length === 0) return null;
  const value = samples.at(-1)!.value;
  return Number.isFinite(value) ? value : null;
}

function latestValidChannelValue(
  sampleMap: ChannelSampleMap,
  key: string,
  isValid: (value: number) => boolean,
): number | null {
  const samples = sampleMap[key];
  if (!samples) return null;
  for (let index = samples.length - 1; index >= 0; index -= 1) {
    const value = samples.at(index)!.value;
    if (Number.isFinite(value) && isValid(value)) return value;
  }
  return null;
}

function latestMessageGroup(
  groups: Record<string, DecodedMessageGroup>,
  messageName: string,
): DecodedMessageGroup | null {
  let latest: DecodedMessageGroup | null = null;
  for (const group of Object.values(groups)) {
    if (group.messageName.toUpperCase() !== messageName) continue;
    if (!latest || group.lastSeenMs > latest.lastSeenMs) latest = group;
  }
  return latest;
}

function messageValue(
  group: DecodedMessageGroup | null,
  key: string,
): string | number | boolean | null {
  const field = group?.lastMessage.fields.find((item) => item.key === key);
  if (!field || field.kind === 'array') return null;
  return field.value;
}

function armedFromBaseMode(value: string | number | boolean | null): boolean | null {
  if (typeof value === 'number') return (Math.trunc(value) & 128) !== 0;
  if (typeof value === 'string') {
    if (value.includes('MAV_MODE_FLAG_SAFETY_ARMED')) return true;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? (Math.trunc(numeric) & 128) !== 0 : false;
  }
  return value === null ? null : false;
}

function validCoordinate(value: number, limit: number): number | null {
  const degrees = value / 1e7;
  return Math.abs(degrees) <= limit ? degrees : null;
}

export interface MavlinkFlightState {
  roll: number | null;
  pitch: number | null;
  batteryPercent: number | null;
  batteryVoltage: number | null;
  batteryCurrent: number | null;
  gpsSatellites: number | null;
  gpsFixType: number | null;
  armed: boolean | null;
  flightMode: string | null;
  heartbeatLastSeenMs: number | null;
  heading: number | null;
  lat: number | null;
  lon: number | null;
}

export function deriveMavlinkFlightState(
  sampleMap: ChannelSampleMap,
  groups: Record<string, DecodedMessageGroup>,
): MavlinkFlightState {
  const rollRadians = latestChannelValue(sampleMap, 'mavlink.ATTITUDE.roll');
  const pitchRadians = latestChannelValue(sampleMap, 'mavlink.ATTITUDE.pitch');
  const yawRadians = latestChannelValue(sampleMap, 'mavlink.ATTITUDE.yaw');
  const roll = rollRadians === null ? null : (rollRadians * 180) / Math.PI;
  const pitch = pitchRadians === null ? null : (pitchRadians * 180) / Math.PI;
  const yaw = yawRadians === null ? null : (yawRadians * 180) / Math.PI;

  const batteryRemaining = latestValidChannelValue(
    sampleMap,
    'mavlink.SYS_STATUS.battery_remaining',
    (value) => value >= 0,
  );
  const voltageMillivolts = latestValidChannelValue(
    sampleMap,
    'mavlink.SYS_STATUS.voltage_battery',
    (value) => value >= 0 && value < 65_535,
  );
  const currentCentiamps = latestValidChannelValue(
    sampleMap,
    'mavlink.SYS_STATUS.current_battery',
    (value) => value >= 0,
  );

  const satellites = latestValidChannelValue(
    sampleMap,
    'mavlink.GPS_RAW_INT.satellites_visible',
    (value) => value >= 0 && value < 255,
  );
  const fixType = gpsFixType(messageValue(latestMessageGroup(groups, 'GPS_RAW_INT'), 'fix_type')) ?? latestValidChannelValue(
    sampleMap,
    'mavlink.GPS_RAW_INT.fix_type',
    (value) => value >= 0,
  );

  const heartbeat = latestMessageGroup(groups, 'HEARTBEAT');
  const customMode = messageValue(heartbeat, 'custom_mode');
  const armed = heartbeat
    ? armedFromBaseMode(messageValue(heartbeat, 'base_mode'))
    : null;

  const hudHeading = latestChannelValue(sampleMap, 'mavlink.VFR_HUD.heading');
  const globalHeading = latestValidChannelValue(
    sampleMap,
    'mavlink.GLOBAL_POSITION_INT.hdg',
    (value) => value >= 0 && value < 65_535,
  );
  // Preserve fractional yaw; VFR_HUD.heading only carries whole degrees.
  const heading = yaw !== null
    ? normalizeHeading(yaw)
    : globalHeading !== null
      ? normalizeHeading(globalHeading / 100)
      : hudHeading !== null
        ? normalizeHeading(hudHeading)
        : null;

  const latitude = latestChannelValue(sampleMap, 'mavlink.GLOBAL_POSITION_INT.lat');
  const longitude = latestChannelValue(sampleMap, 'mavlink.GLOBAL_POSITION_INT.lon');

  return {
    roll,
    pitch,
    batteryPercent: batteryRemaining === null
      ? null
      : Math.min(100, Math.round(batteryRemaining)),
    batteryVoltage: voltageMillivolts === null ? null : voltageMillivolts / 1000,
    batteryCurrent: currentCentiamps === null ? null : currentCentiamps / 100,
    gpsSatellites: satellites === null ? null : Math.round(satellites),
    gpsFixType: fixType === null ? null : Math.round(fixType),
    armed,
    flightMode: customMode === null ? null : String(customMode),
    heartbeatLastSeenMs: heartbeat?.lastSeenMs ?? null,
    heading,
    lat: latitude === null ? null : validCoordinate(latitude, 90),
    lon: longitude === null ? null : validCoordinate(longitude, 180),
  };
}

const FALLBACK_LAT = 30.6586;
const FALLBACK_LON = 104.0648;

export function useMavlinkFlightState(sessionId: string): MavlinkFlightState {
  const unfilteredSampleMap = useSessionStore(
    (state) => state.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES,
  );
  const unfilteredGroups = useSessionStore(
    (state) => state.decodedGroupsBySession[sessionId] ?? EMPTY_DECODED_GROUPS,
  );
  const selectedPeerId = useSessionStore(
    (state) => state.selectedPeerBySession[sessionId] ?? null,
  );
  const sampleMap = useMemo(
    () => filterChannelSamplesByPeer(unfilteredSampleMap, selectedPeerId),
    [unfilteredSampleMap, selectedPeerId],
  );
  const groups = useMemo(
    () => filterDecodedGroupsByPeer(unfilteredGroups, selectedPeerId),
    [unfilteredGroups, selectedPeerId],
  );

  return useMemo(
    () => deriveMavlinkFlightState(sampleMap, groups),
    [groups, sampleMap],
  );
}

export { FALLBACK_LAT, FALLBACK_LON };
