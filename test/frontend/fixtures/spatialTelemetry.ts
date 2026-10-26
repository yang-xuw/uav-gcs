import type { ChannelDescriptor } from '@src/models/session';
import { buildMessageOptions } from '@src/components/session/plot/channelOptions';
import { tuningTelemetryMessages } from './tuningTelemetry.generated';

// Numeric fields come from native wire decoding; channel keys follow the standard publisher contract.
export const spatialTelemetryChannels: ChannelDescriptor[] = tuningTelemetryMessages.flatMap(message => message.fields.flatMap(field =>
  field.kind === 'number' ? [{ sessionId: message.sessionId, channelKey: `mavlink.${message.messageName}.${field.key}`,
    sourceMessageName: message.messageName, sourceFieldKey: field.key, displayName: field.key }] : []));
export const spatialTelemetryMessages = buildMessageOptions(spatialTelemetryChannels, {});
