import { ChevronDown, ChevronRight, Folder } from 'lucide-react';
import { useState } from 'react';
import type { ParameterGroup } from './parameterModel';

export default function ParameterGroups({ groups, selected, onSelect, total }: {
  groups: ParameterGroup[]; selected: string; onSelect: (path: string) => void; total: number;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const render = (groups: ParameterGroup[], depth: number) => groups.map(group => {
    const expanded = !closed.has(group.path);
    return <div key={group.path}>
      <div className={`flex h-8 items-center rounded-md text-xs ${selected === group.path ? 'bg-emerald-500/10 text-emerald-400' : 'text-slate-400 hover:bg-slate-800/60'}`} style={{ paddingLeft: depth * 12 }}>
        {group.children.length > 0 ? <button type="button" aria-label={`${expanded ? 'Collapse' : 'Expand'} ${group.path}`} aria-expanded={expanded}
          onClick={() => setClosed(current => { const next = new Set(current); if (expanded) next.add(group.path); else next.delete(group.path); return next; })}
          className="flex h-7 w-5 shrink-0 items-center justify-center">{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button> : <span className="w-5 shrink-0" />}
        <button type="button" onClick={() => onSelect(group.path)} aria-current={selected === group.path ? 'true' : undefined} title={group.path}
          className="flex h-full min-w-0 flex-1 items-center gap-2 pr-2 text-left"><span className="truncate">{group.label}</span><span className="ml-auto font-mono text-2xs opacity-55">{group.count}</span></button>
      </div>
      {expanded && render(group.children, depth + 1)}
    </div>;
  });
  return <nav aria-label="Parameter groups" className="plot-scrollbar min-h-0 overflow-auto border-r border-slate-800 bg-slate-900/30 p-2">
    <button type="button" aria-current={!selected ? 'true' : undefined} onClick={() => onSelect('')}
      className={`mb-2 flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs ${!selected ? 'bg-emerald-500/10 text-emerald-400' : 'text-slate-400 hover:bg-slate-800/60'}`}>
      <Folder size={13} />All parameters<span className="ml-auto font-mono text-2xs opacity-55">{total}</span>
    </button>
    {render(groups, 0)}
  </nav>;
}
