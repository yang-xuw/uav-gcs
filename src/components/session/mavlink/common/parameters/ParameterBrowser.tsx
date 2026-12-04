import { RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { type ParameterMetadata, type ParameterValue } from '../../../../../models/parameters';
import type { MavlinkParameterValue } from '../../../../../models/session';
import { cancelMavlinkParameterRefresh, setMavlinkParam } from '../../../../../services/SessionBridge';
import { mavlinkParamKey } from '../../../../../store/session/mavlinkStats';
import { mavlinkParamValuesClose } from '../../../../../store/session/parameterSlice';
import { useSessionStore } from '../../../../../store/useSessionStore';
import ParameterDetail from './ParameterDetail';
import ParameterWorkspace from './ParameterWorkspace';
import ParameterOptions from './ParameterOptions';
import type { ParameterDevice } from './useParameterDevice';

interface Props {
  device: ParameterDevice;
  metadataOverrides?: Record<string, ParameterMetadata>;
  metadataOptions?: ReactNode;
  metadataStatus?: string;
  profileControls?: ReactNode;
}
const EMPTY_OVERRIDES: Record<string, ParameterMetadata> = {};
export default function ParameterBrowser({ device, metadataOverrides = EMPTY_OVERRIDES, metadataOptions, metadataStatus, profileControls }: Props) {
  const { sessionId } = device;
  const { live, peerConnected, source, sources, setSourceChoice, params, writes, activity, loading, busy, protocol, setProtocol, refresh } = device;
  const total = activity?.total ?? params.reduce((total, param) => Math.max(total, param.paramCount), 0);
  const received = loading ? activity?.received ?? 0 : params.filter(param => param.value !== null || param.readError).length;
  const transfer = loading ? activity?.transfer : undefined;
  const downloadLabel = transfer?.phase === 'metadata' ? 'Reading definitions…'
    : transfer?.phase === 'values' ? 'Reading values…' : 'Downloading…';
  const progress = transfer ? (transfer.totalBytes > 0 ? Math.min(100, transfer.receivedBytes / transfer.totalBytes * 100) : 0)
    : total > 0 ? Math.min(100, received / total * 100) : 0;
  const error = (message: string | null) => useSessionStore.getState().setSessionWorkspaceError(sessionId, message);
  const save = async (param: MavlinkParameterValue, value: ParameterValue): Promise<boolean> => {
    if (param.protocol !== 'hammer' && mavlinkParamValuesClose(value, param.value)) return true;
    const requestId = crypto.randomUUID(), key = mavlinkParamKey(param);
    error(null);
    useSessionStore.getState().trackMavlinkParameterWrite(sessionId, key, { requestId, name: param.name, value, baselineTimestampMs: param.timestampMs, protocol: param.protocol });
    try {
      await setMavlinkParam(sessionId, { name: param.name, value, paramType: param.paramType, systemId: param.systemId, componentId: param.componentId,
        protocol: param.protocol, parameterId: param.parameterId, requestId }, param.peerId);
      return true;
    } catch (failure) {
      useSessionStore.setState(state => {
        const pending = { ...state.pendingMavlinkParamWritesBySession[sessionId] }; delete pending[key];
        return { pendingMavlinkParamWritesBySession: { ...state.pendingMavlinkParamWritesBySession, [sessionId]: pending } };
      });
      error(`Parameter write failed: ${String(failure)}`); return false;
    }
  };
  const emptyMessage = loading ? 'Reading parameter directory…' : !live ? 'Connect a MAVLink device to read parameters.'
    : activity?.state === 'ready' && total === 0 ? 'The device has no parameters.' : 'Refresh to read the device parameters.';
  return <ParameterWorkspace params={params} contextKey={source?.key ?? ''} getKey={mavlinkParamKey} metadataOverrides={metadataOverrides}
    emptyMessage={emptyMessage} pending={param => Boolean(writes[mavlinkParamKey(param)])}
    summary={<>
      <span className="font-mono text-xs tabular-nums text-slate-500">{received.toLocaleString()}{total > 0 ? ` / ${total.toLocaleString()}` : ''}</span>
      {activity && <span title={activity.message ?? undefined} className={`rounded px-1.5 py-0.5 text-2xs ${['error', 'storage-error', 'unconfirmed'].includes(activity.state) ? 'bg-amber-500/10 text-amber-400' : 'bg-slate-800 text-slate-400'}`}>
        {loading ? downloadLabel : activity.protocol === 'hammer' ? 'Hammer' : 'MAVLink'}</span>}
    </>}
    sourceControls={sources.length > 1 && <select aria-label="Parameter device" value={source?.key ?? ''} onChange={event => setSourceChoice(event.target.value)}
      className="h-8 max-w-60 rounded-md border border-slate-700 bg-slate-900 px-2 text-xs text-slate-300">{sources.map(source => <option key={source.key} value={source.key}>{source.label}</option>)}</select>}
    actions={<>
      <button type="button" title={!live || !peerConnected ? 'Connect to read parameters' : !source ? 'Waiting for HEARTBEAT' : 'Request parameters'} disabled={!live || !peerConnected || !source || busy} onClick={() => void refresh()}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 hover:border-emerald-700 disabled:opacity-40"><RefreshCw size={13} className={loading ? 'animate-spin' : ''} />Refresh</button>
      <ParameterOptions protocol={protocol} onProtocol={setProtocol} metadataOptions={metadataOptions} status={metadataStatus ?? (source?.family === 'hammer' ? 'Metadata supplied by the device' : 'Device parameters')} busy={busy}
        onStop={() => { void cancelMavlinkParameterRefresh(sessionId, source?.peerId).catch(failure => error(String(failure))); }} />
    </>}
    afterHeader={<>
      {loading && <div role="progressbar" aria-label="Parameter download" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100} className="h-0.5 shrink-0 bg-slate-900"><div className="h-full bg-emerald-500 transition-[width]" style={{ width: `${progress}%` }} /></div>}
      {profileControls}
    </>}
    renderDetail={(param, metadata, close) => <ParameterDetail key={mavlinkParamKey(param)} param={param} metadata={metadata}
      sourceLabel={`${param.systemId}/${param.componentId}`} disabled={!live || Boolean(busy)} pending={Boolean(writes[mavlinkParamKey(param)])}
      activity={activity} onClose={close} onSave={value => save(param, value)} />} />;
}
