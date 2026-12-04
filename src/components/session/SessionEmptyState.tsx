import { FolderOpen, Radio } from 'lucide-react';
import OpenFileButton from './OpenFileButton';

interface Props {
  resourceKind: 'live' | 'logs';
  onCreateSession?: () => void;
}

export default function SessionEmptyState({
  resourceKind,
  onCreateSession,
}: Props) {
  const isLive = resourceKind === 'live';

  return (
    <div className="flex h-full items-center justify-center bg-slate-950 px-6">
      <div className="max-w-md text-center">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-slate-500">
          {isLive ? <Radio size={24} /> : <FolderOpen size={24} />}
        </div>
        <h2 className="text-lg font-semibold text-slate-200">
          {isLive ? 'No live connection selected' : 'No log document selected'}
        </h2>
        <p className="mt-2 text-sm leading-6 text-slate-500">
          {isLive
            ? 'Create a serial, TCP, or UDP connection to start monitoring a vehicle.'
            : 'Open an HLG, HLOG, ULG, or UGS file to inspect recorded flight data.'}
        </p>
        {isLive ? (
          <button
            type="button"
            onClick={onCreateSession}
            className="mt-6 inline-flex h-9 items-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-medium text-emerald-50 transition-colors hover:bg-emerald-600"
          >
            <Radio size={15} />
            New Connection
          </button>
        ) : (
          <OpenFileButton
            label="Open Log or Archive"
            className="mx-auto mt-6 flex h-9 items-center gap-2 rounded-lg bg-emerald-700 px-4 text-sm font-medium text-emerald-50 transition-colors hover:bg-emerald-600"
          />
        )}
      </div>
    </div>
  );
}
