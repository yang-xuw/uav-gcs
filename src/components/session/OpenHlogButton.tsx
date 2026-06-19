import { open } from '@tauri-apps/plugin-dialog';
import {
  createSession,
  connectSession,
} from '../../services/SessionBridge';
import { useSessionStore } from '../../store/useSessionStore';

export default function OpenHlogButton() {
  const addSession = useSessionStore((s) => s.addSession);
  const setActiveSession = useSessionStore((s) => s.setActiveSession);
  const setWorkspaceError = useSessionStore((s) => s.setWorkspaceError);

  const handleOpen = async () => {
    setWorkspaceError(null);

    const selected = await open({
      title: 'Open HLOG File',
      filters: [{ name: 'HLOG', extensions: ['hlog'] }],
      multiple: false,
    });

    if (!selected) return; // user cancelled

    const path = selected as string;

    const id = crypto.randomUUID();
    const name = path.split(/[/\\]/).pop() ?? path;

    const config = {
      id,
      name,
      transport: {
        kind: 'file' as const,
        path,
        readOnly: true,
      },
      parser: {
        id: 'hlog' as const,
      },
    };

    try {
      await createSession(config);
      addSession(config);
      setActiveSession(id);
      await connectSession(id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('Failed to open HLOG:', e);
      setWorkspaceError(`Failed to open HLOG: ${msg}`);
    }
  };

  return (
    <button
      onClick={handleOpen}
      className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-emerald-400 hover:text-emerald-300 hover:bg-slate-800 rounded transition-colors w-full"
      title="Open local .hlog file"
    >
      <svg
        className="w-3.5 h-3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        viewBox="0 0 24 24"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-2l-2-2H5a2 2 0 00-2 2z"
        />
      </svg>
      Open HLOG
    </button>
  );
}
