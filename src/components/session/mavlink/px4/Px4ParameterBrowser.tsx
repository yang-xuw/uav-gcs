import { useEffect, useMemo, useState } from 'react';
import {
  EMPTY_PX4_PARAMETER_METADATA_PACKS, getPx4ParameterMetadataPack, loadPx4ParameterMetadataPacks,
  selectPx4ParameterMetadataPackAutomatically, type Px4ParameterMetadataPack,
} from '../../../../data/px4ParameterMetadata';
import { parameterSourceKey } from '../../../../models/parameters';
import { EMPTY_MAVLINK_AUTOPILOT_VERSIONS } from '../../../../store/session/defaults';
import { useSessionStore } from '../../../../store/useSessionStore';
import ParameterBrowser from '../common/parameters/ParameterBrowser';
import type { ParameterDevice } from '../common/parameters/useParameterDevice';

export default function Px4ParameterBrowser({ device }: { device: ParameterDevice }) {
  const { sessionId, source, params } = device;
  const versions = useSessionStore(state => state.mavlinkAutopilotVersionsBySession[sessionId] ?? EMPTY_MAVLINK_AUTOPILOT_VERSIONS);
  const [packId, setPackId] = useState('auto');
  const [packs, setPacks] = useState<Px4ParameterMetadataPack[]>(EMPTY_PX4_PARAMETER_METADATA_PACKS);
  useEffect(() => {
    let disposed = false;
    void loadPx4ParameterMetadataPacks().then(packs => { if (!disposed) setPacks(packs); }).catch(error => {
      if (!disposed) useSessionStore.getState().setSessionWorkspaceError(sessionId, `PX4 metadata: ${String(error)}`);
    });
    return () => { disposed = true; };
  }, [sessionId]);
  const firmware = Object.values(versions).filter(version => parameterSourceKey(version) === source?.key && version.major > 0)
    .sort((a, b) => b.timestampMs - a.timestampMs)[0];
  const auto = useMemo(() => selectPx4ParameterMetadataPackAutomatically(
    params.filter(param => param.protocol !== 'hammer').map(param => param.name), firmware, packs,
  ), [params, firmware, packs]);
  const pack = packId === 'auto' ? auto.pack : getPx4ParameterMetadataPack(packId, packs) ?? auto.pack;
  const metadataStatus = firmware
    ? `PX4 v${firmware.major}.${firmware.minor}.${firmware.patch} · ${pack.label}${auto.reason === 'parameter-match' ? ' (fallback)' : ''}`
    : pack.label;
  const metadataOptions = packs.some(pack => pack.id !== 'none') && <label className="block text-slate-500">
    PX4 metadata
    <select aria-label="PX4 metadata" value={packId} onChange={event => setPackId(event.target.value)}
      className="mt-1 block h-8 w-full rounded-md border border-slate-700 bg-slate-900 px-2 text-slate-300">
      <option value="auto">Automatic</option>
      {packs.filter(pack => pack.id !== 'none').map(pack => <option key={pack.id} value={pack.id}>{pack.label}</option>)}
    </select>
  </label>;
  return <ParameterBrowser device={device} metadataOverrides={pack.params}
    metadataStatus={metadataStatus} metadataOptions={metadataOptions} />;
}
