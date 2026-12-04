import type { ParserDescriptor, TransportConfig } from '../models/session';

/** Display names for transports, shared by the session header, sidebar and create dialog. */
export const TRANSPORT_LABELS: Record<TransportConfig['kind'], string> = {
  serial: 'Serial',
  'tcp-client': 'TCP Client',
  'tcp-server': 'TCP Server',
  udp: 'UDP',
  file: 'File',
};

/** The backend registry's display name (e.g. "MAVLink"), falling back to the raw parser ID. */
export function parserLabel(descriptors: readonly ParserDescriptor[], parserId: string): string {
  return descriptors.find(descriptor => descriptor.id === parserId)?.displayName ?? parserId;
}
