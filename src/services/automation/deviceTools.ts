import { parameterSourceKey } from '../../models/parameters';
import { useSessionStore } from '../../store/useSessionStore';
import { configurationTools } from './deviceConfiguration';
import { firmwareTools } from './deviceFirmware';
import { logTools } from './deviceLogs';
import { operatorTools } from './deviceOperatorTools';
import { parameterTools } from './deviceParameters';
import { rateTools } from './deviceRates';
import { shellDiagnostics } from './deviceShellDiagnostics';
import { pageInputs, pageOf, pagingProperties, sessionVehicleTargets, stringInput, toolSchema } from './deviceTarget';
import type { AutomationTool } from './types';

export const deviceTools: AutomationTool[] = [
  {
    name: 'device_list',
    description: 'Discover identified MAVLink devices on live connections. Pass the returned target fields to the device tools.',
    scope: 'device_read',
    inputSchema: toolSchema({ sessionId: { type: 'string', minLength: 1 }, ...pagingProperties }),
    run(args) {
      const state = useSessionStore.getState();
      const sessionFilter = args.sessionId === undefined ? undefined : stringInput(args.sessionId, 'sessionId');
      const { offset, limit } = pageInputs(args);
      const devices = state.sessionOrder.flatMap(sessionId => {
        if (sessionFilter !== undefined && sessionId !== sessionFilter || state.sessionStatusById[sessionId] !== 'connected') return [];
        const config = state.sessionsById[sessionId];
        const generation = state.sessionGenerationById[sessionId];
        if (!config || config.transport.kind === 'file' || config.parser.id !== 'mavlink' || generation === undefined) return [];
        const peers = state.peersBySession[sessionId] ?? [];
        const versions = state.mavlinkAutopilotVersionsBySession[sessionId] ?? {};
        return sessionVehicleTargets(state, sessionId).flatMap(device => {
          const peer = device.peerId ? peers.find(peer => peer.peerId === device.peerId && peer.connected) : undefined;
          if (!peer && (device.peerId || config.transport.kind === 'tcp-server' || config.transport.kind === 'udp')) return [];
          const target = {
            sessionId, generation, systemId: device.systemId, componentId: device.componentId,
            ...(peer ? { peerId: peer.peerId, peerConnectedAtMs: peer.connectedAtMs } : {}),
          };
          return [{ target, sessionName: config.name, label: device.label, family: device.family, features: device.features,
            heartbeat: device.heartbeat ?? null, firmware: versions[parameterSourceKey(device)] ?? null }];
        });
      });
      return pageOf(devices, offset, limit);
    },
  },
  ...parameterTools,
  ...configurationTools,
  ...rateTools,
  ...logTools,
  ...operatorTools,
  shellDiagnostics,
  ...firmwareTools,
];
