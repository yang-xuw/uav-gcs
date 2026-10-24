import type { DecodedMessage } from '../../models/session';
import { RADIO_CHANNEL_COUNT, RADIO_TELEMETRY_STALE_MS } from '../../models/radio';
import { decodedFieldValue, decodedMetaNumber } from '../../store/session/mavlinkStats';

export function radioMessage(groups: Record<string, { lastMessage: DecodedMessage }> | undefined,
  target: { peerId?: string; systemId: number; componentId: number } | undefined): DecodedMessage | undefined {
  if (!target) return undefined;
  let latest: DecodedMessage | undefined;
  for (const { lastMessage: message } of Object.values(groups ?? {})) {
    if (message.messageName !== 'RC_CHANNELS' || message.peerId !== target.peerId
      || decodedMetaNumber(message, 'systemId') !== target.systemId || decodedMetaNumber(message, 'componentId') !== target.componentId) continue;
    if (!latest || message.timestampMs > latest.timestampMs) latest = message;
  }
  return latest;
}
export function radioTelemetry(message: DecodedMessage | undefined, live: boolean, now: number) {
  const stale = Boolean(message && now - message.timestampMs > RADIO_TELEMETRY_STALE_MS);
  const count = message ? decodedFieldValue(message, 'chancount') : null;
  const available = live && Boolean(message) && !stale;
  const channels = Array.from({ length: RADIO_CHANNEL_COUNT }, (_, index) => {
    if (!available || !message || typeof count !== 'number' || !Number.isInteger(count) || index >= count) return null;
    const raw = decodedFieldValue(message, `chan${index + 1}_raw`);
    return typeof raw === 'number' && Number.isInteger(raw) && raw > 0 && raw < 65535 ? raw : null;
  });
  const status = !live ? 'Disconnected' : !message ? 'Waiting for RC_CHANNELS' : stale ? 'Telemetry stale' : channels.some(value => value !== null) ? 'Receiving' : 'No valid channels';
  return { channels, status, receiving: status === 'Receiving' };
}
