import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { RowHeightIndex } from '../../../data/RowHeightIndex';
import type { Px4ParameterMetadata } from '../../../data/px4ParameterMetadata';
import type { MavlinkParameterValue } from '../../../models/session';
import { mavlinkParamKey } from '../../../store/session/mavlinkStats';

type Row = { kind: 'group'; key: string; group: string; count: number; }
  | { kind: 'parameter'; key: string; group: string; param: MavlinkParameterValue; };

interface Props {
  groups: { group: string; params: MavlinkParameterValue[]; }[];
  metadata: Record<string, Px4ParameterMetadata>;
  editingKey: string | null;
  resetKey: string;
  renderParameter: (param: MavlinkParameterValue, group: string) => ReactNode;
}

export default function VirtualParameterList({ groups, metadata, editingKey, resetKey, renderParameter }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 420, resetKey });
  if (viewport.resetKey !== resetKey) setViewport({ ...viewport, resetKey, top: 0 });
  const { rows, heights, byKey } = useMemo(() => {
    const rows: Row[] = [];
    const heights = new RowHeightIndex();
    const byKey = new Map<string, number>();
    for (const group of groups) {
      rows.push({ kind: 'group', key: `group:${group.group}`, group: group.group, count: group.params.length });
      heights.append(24);
      for (const param of group.params) {
        const key = mavlinkParamKey(param);
        byKey.set(key, rows.length);
        rows.push({ kind: 'parameter', key, group: group.group, param });
        heights.append(metadata[param.name]?.summary ? 44 : 34);
      }
    }
    return { rows, heights, byKey };
  }, [groups, metadata]);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const resize = () => setViewport(current => ({ ...current, height: element.clientHeight || 420 }));
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (host.current) host.current.scrollTop = 0;
  }, [resetKey]);

  const top = Math.min(viewport.top, Math.max(0, heights.total - viewport.height));
  const first = heights.indexAt(Math.max(0, top - 200));
  const last = Math.min(rows.length, heights.indexAt(top + viewport.height + 200) + 1);
  const visible = new Set(Array.from({ length: Math.max(0, last - first) }, (_, offset) => first + offset));
  // Keep the focused editor mounted when it scrolls outside the viewport.
  const editorIndex = editingKey ? byKey.get(editingKey) : undefined;
  if (editorIndex !== undefined) visible.add(editorIndex);

  return <div ref={host} onScroll={event => { const top = event.currentTarget.scrollTop; setViewport(current => ({ ...current, top })); }}
    className="plot-scrollbar min-h-0 flex-1 overflow-auto rounded border border-slate-700 bg-slate-900"
    data-testid="parameter-scroll">
    <div className="sticky top-0 z-10 grid grid-cols-[minmax(11rem,1.3fr)_8.5rem_4rem_7rem_4.5rem_5rem_4.5rem] gap-2 border-b border-slate-700 bg-slate-900 px-2 py-1 text-[9px] uppercase text-slate-600">
      <span>Name</span><span>Value</span><span>Unit</span><span>Type</span><span>Index</span><span>Updated</span><span className="text-right">Edit</span>
    </div>
    <div className="relative" style={{ height: heights.total }}>
      {[...visible].sort((a, b) => a - b).map(index => {
        const row = rows[index];
        return <div key={row.key} className="absolute left-0 right-0" style={{ top: heights.offset(index), height: heights.offset(index + 1) - heights.offset(index) }}>
          {row.kind === 'group'
            ? <div className="h-full border-b border-slate-800 bg-slate-950/70 px-2 py-1 text-[9px] uppercase tracking-wide text-slate-500">
              {row.group}<span className="ml-2 font-mono text-slate-600">{row.count}</span>
            </div>
            : renderParameter(row.param, row.group)}
        </div>;
      })}
    </div>
  </div>;
}
