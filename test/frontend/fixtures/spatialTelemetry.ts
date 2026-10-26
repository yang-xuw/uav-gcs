import { buildMessageOptions } from '@src/components/session/plot/channelOptions';
import { tuningTelemetryChannels } from './tuningTelemetry.generated';

export const spatialTelemetryChannels = tuningTelemetryChannels;
export const spatialTelemetryMessages = buildMessageOptions(spatialTelemetryChannels, {});
