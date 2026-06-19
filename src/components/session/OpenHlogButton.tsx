import { open } from '@tauri-apps/plugin-dialog';
import {
  createSession,
  connectSession,
} from '../../services/SessionBridge';
import { appendAppLog } from '../../store/useAppLogStore';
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
      appendAppLog({
        level: 'info',
        scope: 'hlog',
        message: `Opened HLOG file: ${name}`,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error('Failed to open HLOG:', e);
      setWorkspaceError(`Failed to open HLOG: ${msg}`);
    }
  };

  return (
    <button
      onClick={handleOpen}
      className="flex h-9 w-full items-center gap-2 rounded-md border border-slate-800 px-3 text-xs text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-900 hover:text-emerald-300"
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
