import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { RowHeightIndex } from '../../../../data/RowHeightIndex';
import type { ParameterMetadata } from '../../../../models/parameters';
import type { MavlinkParameterValue } from '../../../../models/session';
import { mavlinkParamKey } from '../../../../store/session/mavlinkStats';

type Row = { kind: 'group'; key: string; group: string; count: number; }
  | { kind: 'parameter'; key: string; group: string; param: MavlinkParameterValue; };

interface Props {
  groups: { group: string; params: MavlinkParameterValue[]; }[];
  metadata: Record<string, ParameterMetadata>;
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
      heights.append(28);
      for (const param of group.params) {
        const key = mavlinkParamKey(param);
        byKey.set(key, rows.length);
        rows.push({ kind: 'parameter', key, group: group.group, param });
        heights.append(metadata[param.name]?.summary || metadata[param.name]?.description ? 52 : 40);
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
    className="plot-scrollbar min-h-0 min-w-0 flex-1 overflow-auto bg-slate-950"
    data-testid="parameter-scroll">
    <div className="parameter-columns sticky top-0 z-10 border-b border-slate-800 bg-slate-900 px-3 py-2 text-2xs text-slate-500">
      <span>Parameter</span><span>Value</span><span>Unit</span>
    </div>
    <div className="relative" style={{ height: heights.total }}>
      {[...visible].sort((a, b) => a - b).map(index => {
        const row = rows[index];
        return <div key={row.key} className="absolute left-0 right-0" style={{ top: heights.offset(index), height: heights.offset(index + 1) - heights.offset(index) }}>
          {row.kind === 'group'
            ? <div className="h-full bg-slate-900/45 px-3 py-1.5 text-2xs text-slate-500">
              {row.group}<span className="ml-2 font-mono text-slate-600">{row.count}</span>
            </div>
            : renderParameter(row.param, row.group)}
        </div>;
      })}
    </div>
  </div>;
}
