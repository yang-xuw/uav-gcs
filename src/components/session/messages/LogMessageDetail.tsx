import { ChevronLeft, ChevronRight, LoaderCircle, RotateCcw } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { SessionMessageQueryResponse } from '../../../models/session';
import type { DecodedMessageGroup } from '../../../store/session/types';
import { useSessionStore } from '../../../store/useSessionStore';
import DecodedMessageFields from './DecodedMessageFields';
import MessageDetailStats from './MessageDetailStats';
import { MessageHistoryReader } from './MessageHistoryReader';
import { averageMessageRate, displayMessageName, formatLogTime } from './messageInspectorUtils';
import { useMessageContextMenu } from './useMessageContextMenu';
import { useSessionAnalysis } from '../analysis/useSessionAnalysis';

type Position =
  | { recordIndex: number; timestampUs?: never; }
  | { timestampUs: number; recordIndex?: never; };

interface Props {
  sessionId: string;
  generation: number;
  group: DecodedMessageGroup;
  ready: boolean;
  onRecordChange: (record: SessionMessageQueryResponse | null) => void;
}

interface ReadResult {
  key: string;
  data?: SessionMessageQueryResponse;
  error?: string;
}

export default function LogMessageDetail({ sessionId, generation, group, ready, onRecordChange }: Props) {
  const { analysis, linked } = useSessionAnalysis(sessionId);
  const publishingTime = useRef(false);
  const stepping = useRef(false);
  const savedView = useSessionStore(state => state.messageInspectorBySession[sessionId]);
  const updateView = useSessionStore(state => state.updateMessageInspector);
  const [position, setPosition] = useState<Position>(() => {
    const time = analysis.playback.getSnapshot().timeSeconds;
    if (linked && time !== null && time * 1e6 !== savedView?.timestampUs) return { timestampUs: time * 1e6 };
    if (savedView?.recordMessageKey === group.messageKey && savedView.recordIndex !== undefined) {
      return { recordIndex: savedView.recordIndex };
    }
    return savedView?.timestampUs === undefined
      ? { recordIndex: 0 }
      : { timestampUs: savedView.timestampUs };
  });
  const [retry, setRetry] = useState(0);
  const [reader] = useState(() => new MessageHistoryReader());
  const [result, setResult] = useState<ReadResult | null>(null);
  const request = useMemo(
    () => ({ sessionId, generation, messageKey: group.messageKey, ...position }),
    [sessionId, generation, group.messageKey, position],
  );
  const requestKey = JSON.stringify([request, retry]);

  useEffect(() => () => reader.cancel(), [reader]);

  useEffect(() => {
    if (!linked) return;
    const follow = () => {
      if (publishingTime.current) return;
      const time = analysis.playback.getSnapshot().timeSeconds;
      if (time === null) return;
      stepping.current = false;
      setPosition(previous => previous.timestampUs === time * 1e6 ? previous : { timestampUs: time * 1e6 });
    };
    const unsubscribe = analysis.playback.subscribe(follow);
    const time = analysis.playback.getSnapshot().timeSeconds;
    const saved = useSessionStore.getState().messageInspectorBySession[sessionId];
    const frame = time !== null && time * 1e6 !== saved?.timestampUs ? requestAnimationFrame(follow) : null;
    return () => { unsubscribe(); if (frame !== null) cancelAnimationFrame(frame); };
  }, [analysis, linked, sessionId]);

  useEffect(() => {
    if (!ready) {
      reader.cancel();
      return;
    }
    reader.request(request, (outcome, latest) => {
      setResult({ key: requestKey, ...outcome });
      if (outcome.data && latest) {
        publishingTime.current = true;
        analysis.includeRange({ min: outcome.data.firstTimestampUs / 1e6, max: outcome.data.lastTimestampUs / 1e6 });
        publishingTime.current = false;
        const sharedTime = linked && !stepping.current ? analysis.playback.getSnapshot().timeSeconds : null;
        updateView(sessionId, {
          timestampUs: request.timestampUs ?? (sharedTime === null ? outcome.data.timestampUs : sharedTime * 1e6),
          recordIndex: outcome.data.recordIndex,
          recordMessageKey: request.messageKey,
        });
        if (linked && stepping.current && request.recordIndex !== undefined) {
          stepping.current = false;
          publishingTime.current = true;
          analysis.seek(outcome.data.timestampUs / 1e6);
          publishingTime.current = false;
        }
      }
    });
  }, [ready, reader, request, requestKey, sessionId, updateView, analysis, linked]);

  const loading = ready && result?.key !== requestKey;
  const data = result?.data;
  const error = result?.key === requestKey ? result.error : undefined;
  useLayoutEffect(() => {
    onRecordChange(ready && !error ? data ?? null : null);
    return () => onRecordChange(null);
  }, [data, error, onRecordChange, ready]);
  const { onContextMenu, plotDialog } = useMessageContextMenu(ready && !error ? data?.message ?? null : null, data?.timestampUs);
  const selectIndex = (index: number) => {
    if (!data) return;
    stepping.current = true;
    setPosition({ recordIndex: Math.max(0, Math.min(data.recordCount - 1, index)) });
  };
  const sharedTime = linked ? analysis.playback.getSnapshot().timeSeconds : null;
  const cursorTime = data
    ? Math.min(data.lastTimestampUs, Math.max(data.firstTimestampUs, sharedTime === null ? position.timestampUs ?? data.timestampUs : sharedTime * 1e6))
    : 0;

  let content;
  if (!ready) {
    content = <p role="status" className="text-xs text-slate-500">
      Loading log… Message history will be available when loading finishes.
    </p>;
  } else if (error) {
    content = <div role="alert" className="flex items-center gap-2 text-xs text-amber-400">
      {error}
      <button
        type="button"
        aria-label="Retry message query"
        onClick={() => setRetry(value => value + 1)}
        className="rounded p-1 hover:bg-slate-800"
      >
        <RotateCcw size={14} />
      </button>
    </div>;
  } else if (data) {
    content = <DecodedMessageFields message={data.message} />;
  } else {
    content = <p role="status" className="text-xs text-slate-500">Loading record…</p>;
  }

  return (
    <div onContextMenu={onContextMenu} className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-10 shrink-0 items-center border-b border-slate-800 px-3 text-sm font-medium text-slate-200">
        {displayMessageName(group.messageName)}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3" aria-busy={loading}>
        <MessageDetailStats
          count={data?.recordCount ?? group.count}
          rateHz={data ? averageMessageRate(data.recordCount, data.firstTimestampUs, data.lastTimestampUs) : null}
          rateLabel="Avg. rate"
          timestamp={data ? formatLogTime(data.timestampUs) : '—'}
          timeLabel="Record time"
        />
        {content}
      </div>
      {data && (
        <div className="shrink-0 border-t border-slate-800 bg-slate-900 px-3 py-2.5">
          <div className="mb-2 flex items-center gap-2 text-xs">
            <button
              type="button"
              title="Previous record"
              aria-label="Previous record"
              disabled={loading || data.recordIndex === 0}
              onClick={() => selectIndex(data.recordIndex - 1)}
              className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              title="Next record"
              aria-label="Next record"
              disabled={loading || data.recordIndex + 1 === data.recordCount}
              onClick={() => selectIndex(data.recordIndex + 1)}
              className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-30"
            >
              <ChevronRight size={15} />
            </button>
            <span className="font-mono tabular-nums text-slate-200" aria-label="Record position">
              {(data.recordIndex + 1).toLocaleString()} / {data.recordCount.toLocaleString()}
            </span>
            {loading && <LoaderCircle size={13} className="animate-spin text-cyan-400" aria-label="Loading record" />}
            <span className="ml-auto font-mono tabular-nums text-slate-300" aria-label="Record timestamp">
              {formatLogTime(data.timestampUs)}
            </span>
          </div>
          <input
            type="range"
            aria-label="Message timeline"
            aria-valuetext={`${formatLogTime(cursorTime)}, record ${data.recordIndex + 1} of ${data.recordCount}`}
            min={data.firstTimestampUs}
            max={data.lastTimestampUs}
            step={1}
            value={cursorTime}
            disabled={data.firstTimestampUs === data.lastTimestampUs}
            onChange={event => {
              const timestampUs = Number(event.target.value);
              stepping.current = false;
              setPosition({ timestampUs });
              if (linked) {
                publishingTime.current = true; analysis.seek(timestampUs / 1e6, false); publishingTime.current = false;
              }
            }}
            onPointerUp={() => { if (linked) analysis.commit(); }}
            onKeyUp={() => { if (linked) analysis.commit(); }}
            onBlur={() => { if (linked) analysis.commit(); }}
            onKeyDown={event => {
              const directions: Record<string, number> = {
                ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10,
              };
              if (event.key in directions) {
                event.preventDefault();
                if (!loading) selectIndex(data.recordIndex + directions[event.key]);
              } else if (event.key === 'Home' || event.key === 'End') {
                event.preventDefault();
                selectIndex(event.key === 'Home' ? 0 : data.recordCount - 1);
              }
            }}
            className="block w-full cursor-pointer accent-emerald-500 disabled:cursor-default"
          />
          <div className="mt-1 flex justify-between font-mono text-2xs tabular-nums text-slate-500">
            <span>{formatLogTime(data.firstTimestampUs)}</span>
            <span>{formatLogTime(data.lastTimestampUs)}</span>
          </div>
        </div>
      )}
      {plotDialog}
    </div>
  );
}
