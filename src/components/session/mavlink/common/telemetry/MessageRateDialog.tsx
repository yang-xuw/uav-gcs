import { useEffect, useState } from 'react';
import { messageIntervalKey, messageIntervalPending, type MessageRateTarget } from '../../../../../models/mavlink/messageInterval';
import { intervalFromRate, MAX_MESSAGE_INTERVAL_US, messageRateAvailableAfter, messageRateUnavailable, setMessageInterval } from '../../../../../services/mavlink/messageIntervals';
import { useSessionStore } from '../../../../../store/useSessionStore';
import Modal from '../../../../ui/Modal';
import { computeMessageRate } from '../../../messages/messageInspectorUtils';

interface Props {
  target: MessageRateTarget;
  onClose: () => void;
}
const actionClass = 'rounded-md border border-slate-700 px-3 py-2 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-40';

function acceptedIntervalLabel(intervalUs: number) {
  if (intervalUs === -1) return 'Stream stopped';
  if (intervalUs === 0) return 'Default rate restored';
  return `Accepted · ${Number((1_000_000 / intervalUs).toPrecision(6))} Hz`;
}

export default function MessageRateDialog({ target, onClose }: Props) {
  const status = useSessionStore(state => state.messageIntervalsBySession[target.sessionId]?.[messageIntervalKey(target)]);
  const pending = useSessionStore(state => Object.values(state.messageIntervalsBySession[target.sessionId] ?? {})
    .find(value => value.peerId === target.peerId && messageIntervalPending(value)));
  const unavailable = useSessionStore(state => messageRateUnavailable(target, state));
  const availableAfter = useSessionStore(state => messageRateAvailableAfter(target, state));
  const group = useSessionStore(state => state.decodedGroupsBySession[target.sessionId]?.[target.messageKey]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const observed = group ? computeMessageRate(group.recentTimestamps, now) : 0;
  const [rate, setRate] = useState(() => {
    if (status && status.intervalUs > 0) return String(Number((1_000_000 / status.intervalUs).toPrecision(6)));
    return observed > 0 ? String(Number(observed.toFixed(1))) : '50';
  });
  const [error, setError] = useState<string | null>(null);
  const otherPending = pending && messageIntervalKey(pending) !== messageIntervalKey(target);
  const retry = status?.state === 'unconfirmed' && !otherPending;
  const cooldown = Math.max(0, Math.ceil((availableAfter - now) / 1000));
  const disabled = Boolean(unavailable || pending || cooldown);

  const submit = async (interval: number) => {
    setError(null);
    try {
      await setMessageInterval(target, interval);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  const apply = () => {
    try {
      void submit(intervalFromRate(Number(rate), target.minIntervalUs));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  const accepted = status?.state === 'accepted' ? acceptedIntervalLabel(status.intervalUs) : null;
  const message = unavailable ?? (otherPending ? 'Another rate change is pending on this link.' : error ?? status?.message ?? accepted
    ?? (status?.state === 'pending' ? 'Waiting for device acknowledgement…' : null));

  return <Modal open title="Message rate" description={`${target.messageName} · ID ${target.messageId} · ${target.systemId}/${target.componentId}${target.peerAddr ? ` · ${target.peerAddr}` : ''}`}
    widthClassName="w-[440px]" onClose={onClose}>
    <div className="space-y-4 p-5">
      <div className="flex justify-between text-xs text-slate-400"><span>Measured receive rate</span><span className="font-mono tabular-nums">{observed.toFixed(1)} Hz</span></div>
      <label className="block text-xs text-slate-300">Send rate (Hz)
        <input aria-label="Send rate (Hz)" type="number" step="any" min={1_000_000 / MAX_MESSAGE_INTERVAL_US} max={1_000_000 / target.minIntervalUs}
          value={rate} disabled={disabled} onChange={event => { setRate(event.target.value); setError(null); }}
          className="mt-2 h-9 w-full rounded-md border border-slate-700 bg-slate-950 px-3 font-mono outline-none focus:border-emerald-500 disabled:opacity-50" />
      </label>
      <div className="flex flex-wrap gap-2">{[0.5, 1, 10, 50, 100].map(value => <button key={value} type="button" disabled={disabled}
        className="whitespace-nowrap rounded border border-slate-700 px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 disabled:opacity-40"
        onClick={() => { setRate(String(value)); setError(null); }}>{value} Hz</button>)}</div>
      {message && <p role={error || status?.state === 'rejected' || status?.state === 'unconfirmed' ? 'alert' : 'status'}
        className={`text-xs ${accepted && !unavailable && !error && !otherPending ? 'text-emerald-400' : 'text-slate-400'}`}>{message}</p>}
      {cooldown > 0 && <p className="text-xs text-slate-400">Next change available in {cooldown}s.</p>}
      <p className="text-2xs text-slate-500">Runtime setting · this link only</p>
      <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-4">
        <button type="button" className={actionClass} disabled={disabled} onClick={() => void submit(0)}>Restore default</button>
        <button type="button" className={actionClass} disabled={disabled} onClick={() => void submit(-1)}>Stop stream</button>
        <button type="button" disabled={Boolean(unavailable || cooldown) || Boolean(pending) && !retry}
          className="ml-auto rounded-md bg-emerald-500/15 px-4 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40"
          onClick={() => retry && status ? void submit(status.intervalUs) : apply()}>{retry ? 'Retry' : 'Apply'}</button>
      </div>
    </div>
  </Modal>;
}
