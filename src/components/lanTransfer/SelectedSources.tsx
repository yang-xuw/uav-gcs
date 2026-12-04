import { File, Folder, Plus, X } from 'lucide-react';
import { memo } from 'react';
import type { LanSource } from '../../models/lanTransfer';
import { addLanSources, setLanSources } from '../../services/lanTransfer';
import { useLanTransferStore } from '../../store/useLanTransferStore';
import Button from '../ui/Button';
import { openAddMenu, transferSize, transferTime, useTransferAction } from './lanTransferUi';

function SourceRow({ source, onRemove }: { source: LanSource; onRemove: () => void; }) {
  const Icon = source.directory ? Folder : File;
  return <li className="flex items-start gap-3 px-4 py-3">
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-700/70 bg-slate-800 text-slate-400">
      <Icon size={17} />
    </span>
    <div className="min-w-0 flex-1">
      <div className="flex items-start justify-between gap-2">
        <span className="truncate text-sm font-medium text-slate-100" title={source.path}>{source.name}</span>
        <span className="shrink-0 text-xs tabular-nums text-slate-300">{source.bytes === null ? 'Folder' : transferSize(source.bytes)}</span>
      </div>
      <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-slate-400">
        <div className="flex flex-wrap gap-x-1.5"><dt className="text-slate-500">Created</dt><dd>{transferTime(source.createdAtMs)}</dd></div>
        <div className="flex flex-wrap gap-x-1.5"><dt className="text-slate-500">Modified</dt><dd>{transferTime(source.modifiedAtMs)}</dd></div>
      </dl>
    </div>
    <Button size="sm" variant="ghost" className="!w-8 !px-0" onClick={onRemove} aria-label={`Remove ${source.name}`} icon={<X size={15} />} />
  </li>;
}

function SelectedSources() {
  const sources = useLanTransferStore(state => state.sources);
  const { busy, run } = useTransferAction();

  return <section aria-labelledby="lan-sources-title" className="lan-surface">
    <header className="lan-section-header">
      <div>
        <h2 id="lan-sources-title" className="text-sm font-semibold text-slate-100">Files to share</h2>
        <p className="mt-1 text-xs text-slate-500">{sources.length ? `${sources.length} ${sources.length === 1 ? 'item' : 'items'} selected` : 'Choose files or a folder'}</p>
      </div>
      <Button size="sm" icon={<Plus size={14} />} disabled={busy} aria-haspopup="menu"
        onClick={event => openAddMenu(event, directory => { void run(() => addLanSources(directory)); })}>Add…</Button>
    </header>
    {sources.length > 0 && <>
      <ul aria-label="Selected files and folders" className="plot-scrollbar max-h-64 divide-y divide-slate-800 overflow-y-auto">
        {sources.map(source => <SourceRow key={source.path} source={source} onRemove={() => setLanSources(sources.filter(item => item.path !== source.path))} />)}
      </ul>
      <footer className="flex justify-end border-t border-slate-800 px-3 py-1.5">
        <Button size="sm" variant="ghost" onClick={() => setLanSources([])}>Clear selection</Button>
      </footer>
    </>}
  </section>;
}

export default memo(SelectedSources);
