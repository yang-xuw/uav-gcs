import { Archive } from 'lucide-react';
import { openSessionArchiveFromFile } from '../../services/SessionArchive';
import { appendAppLog } from '../../store/useAppLogStore';
import { useSessionStore } from '../../store/useSessionStore';

export default function OpenSessionArchiveButton() {
  const setWorkspaceError = useSessionStore((s) => s.setWorkspaceError);

  const handleOpen = async () => {
    setWorkspaceError(null);

    try {
      const result = await openSessionArchiveFromFile();
      if (!result) return;

      appendAppLog({
        level: 'info',
        scope: `session:${result.sessionId}`,
        message: `Opened session archive: ${result.name}`,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('Failed to open session archive:', e);
      setWorkspaceError(`Failed to open session archive: ${msg}`);
    }
  };

  return (
    <button
      type="button"
      onClick={handleOpen}
      className="flex h-9 w-full items-center gap-2 rounded-md border border-slate-800 px-3 text-xs text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-900 hover:text-cyan-300"
      title="Open saved .ugcssession archive"
    >
      <Archive size={14} />
      Open Archive
    </button>
  );
}
