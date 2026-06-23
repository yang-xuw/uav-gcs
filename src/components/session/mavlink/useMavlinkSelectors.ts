import { useMemo } from 'react';
import {
  EMPTY_CHANNEL_SAMPLES,
  EMPTY_DECODED_GROUPS,
  filterChannelSamplesByPeer,
  filterDecodedGroupsByPeer,
  useSessionStore,
  type DecodedMessageGroup,
} from '../../../store/useSessionStore';
import type { ChannelSample } from '../../../services/SessionBridge';

// ---------------------------------------------------------------------------
// Primitive helpers
// ---------------------------------------------------------------------------

function latestSample(samples: ChannelSample[] | undefined): number | null {
  if (!samples || samples.length === 0) return null;
  return samples[samples.length - 1].value;
}

function latestChannelValue(
  sampleMap: Record<string, ChannelSample[]>,
  key: string,
): number | null {
  return latestSample(sampleMap[key]);
}

function latestValidBattery(
  sampleMap: Record<string, ChannelSample[]>,
): number | null {
  const samples = sampleMap['mavlink.SYS_STATUS.battery_remaining'];
  if (!samples) return null;
  for (let i = samples.length - 1; i >= 0; i--) {
    if (samples[i].value >= 0) return samples[i].value;
  }
  return null;
}

function latestHeartbeatGroup(
  groups: Record<string, DecodedMessageGroup>,
): DecodedMessageGroup | null {
  let best: DecodedMessageGroup | null = null;
  for (const g of Object.values(groups)) {
    if (g.messageName !== 'HEARTBEAT') continue;
    if (!best || g.lastSeenMs > best.lastSeenMs) best = g;
  }
  return best;
}

function heartbeatField(
  group: DecodedMessageGroup | null,
  key: string,
): string | null {
  if (!group) return null;
  const f = group.lastMessage.fields.find((x) => x.key === key);
  if (!f) return null;
  if (f.kind === 'string') return f.value;
  if (f.kind === 'number') return String(f.value);
  if (f.kind === 'boolean') return String(f.value);
  return null;
}

function isArmedFromBaseMode(baseMode: string | null): boolean {
  if (!baseMode) return false;
  return baseMode.includes('MAV_MODE_FLAG_SAFETY_ARMED');
}

// ---------------------------------------------------------------------------
// Flight state
// ---------------------------------------------------------------------------

export interface MavlinkFlightState {
  roll: number;
  pitch: number;
  yaw: number;
  alt: number;
  battery: number;
  gpsSats: number;
  armed: boolean;
  flightMode: string;
  lat: number | null;
  lon: number | null;
}

const FALLBACK_LAT = 30.6586;
const FALLBACK_LON = 104.0648;

export function useMavlinkFlightState(sessionId: string): MavlinkFlightState {
  const unfilteredSampleMap = useSessionStore(
    (s) => s.channelSamplesBySession[sessionId] ?? EMPTY_CHANNEL_SAMPLES,
  );
  const unfilteredGroups = useSessionStore(
    (s) => s.decodedGroupsBySession[sessionId] ?? EMPTY_DECODED_GROUPS,
  );
  const selectedPeerId = useSessionStore((s) => s.selectedPeerBySession[sessionId] ?? null);
  const sampleMap = useMemo(
    () => filterChannelSamplesByPeer(unfilteredSampleMap, selectedPeerId),
    [unfilteredSampleMap, selectedPeerId],
  );
  const groups = useMemo(
    () => filterDecodedGroupsByPeer(unfilteredGroups, selectedPeerId),
    [unfilteredGroups, selectedPeerId],
  );

  return useMemo(() => {
    // Attitude: rad → deg
    const rollRaw = latestChannelValue(sampleMap, 'mavlink.ATTITUDE.roll');
    const pitchRaw = latestChannelValue(sampleMap, 'mavlink.ATTITUDE.pitch');
    const yawRaw = latestChannelValue(sampleMap, 'mavlink.ATTITUDE.yaw');
    const roll = rollRaw != null ? (rollRaw * 180) / Math.PI : 0;
    const pitch = pitchRaw != null ? (pitchRaw * 180) / Math.PI : 0;
    const yaw = yawRaw != null ? (yawRaw * 180) / Math.PI : 0;

    // Altitude: prefer GLOBAL_POSITION_INT.relative_alt (mm→m), fallback VFR_HUD.alt (m)
    const relAlt = latestChannelValue(sampleMap, 'mavlink.GLOBAL_POSITION_INT.relative_alt');
    const vfrAlt = latestChannelValue(sampleMap, 'mavlink.VFR_HUD.alt');
    const alt = relAlt != null ? relAlt / 1000 : vfrAlt != null ? vfrAlt : 0;

    // Battery: ignore negative
    const batt = latestValidBattery(sampleMap);
    const battery = batt != null ? Math.round(batt) : 0;

    // GPS
    const sats = latestChannelValue(sampleMap, 'mavlink.GPS_RAW_INT.satellites_visible');
    const gpsSats = sats != null ? Math.max(0, Math.round(sats)) : 0;

    // Heartbeat
    const hb = latestHeartbeatGroup(groups);
    const baseMode = heartbeatField(hb, 'base_mode');
    const customMode = heartbeatField(hb, 'custom_mode');
    const armed = isArmedFromBaseMode(baseMode);
    const flightMode = customMode ?? 'UNKNOWN';

    // Position: MAVLink integer degrees → decimal
    const latRaw = latestChannelValue(sampleMap, 'mavlink.GLOBAL_POSITION_INT.lat');
    const lonRaw = latestChannelValue(sampleMap, 'mavlink.GLOBAL_POSITION_INT.lon');
    const lat = latRaw != null && Number.isFinite(latRaw) ? latRaw / 1e7 : null;
    const lon = lonRaw != null && Number.isFinite(lonRaw) ? lonRaw / 1e7 : null;

    return { roll, pitch, yaw, alt, battery, gpsSats, armed, flightMode, lat, lon };
  }, [sampleMap, groups]);
}

export { FALLBACK_LAT, FALLBACK_LON };
