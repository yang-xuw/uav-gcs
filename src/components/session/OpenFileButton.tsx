import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen } from 'lucide-react';
import { openSessionArchivePath } from '../../services/SessionArchive';
import {
  connectSession,
  createSession,
  type SessionConfig,
} from '../../services/SessionBridge';
import { appendAppLog } from '../../store/useAppLogStore';
import { useSessionStore } from '../../store/useSessionStore';
import { showToast } from '../../store/useToastStore';

type SupportedFileKind = 'ugs' | 'hlog' | 'ulg';

function fileKind(path: string): SupportedFileKind | null {
  const lower = path.toLowerCase();
  if (lower.endsWith('.ugs')) return 'ugs';
  if (lower.endsWith('.hlog')) return 'hlog';
  if (lower.endsWith('.ulg')) return 'ulg';
  return null;
}

interface Props {
  onOpened?: (sessionId: string) => void;
  label?: string;
  className?: string;
}

export default function OpenFileButton({
  onOpened,
  label = 'Open',
  className = 'flex h-9 w-full items-center gap-2 rounded-md border border-slate-800 px-3 text-xs text-slate-400 transition-colors hover:border-slate-700 hover:bg-slate-900 hover:text-emerald-300',
}: Props) {
  const addSession = useSessionStore((s) => s.addSession);
  const setActiveSession = useSessionStore((s) => s.setActiveSession);
  const setSessionStatusLocally = useSessionStore((s) => s.setSessionStatusLocally);

  const handleOpen = async () => {
    try {
      const selected = await open({
        title: 'Open',
        filters: [
          {
            name: 'UAV GCS Files',
            extensions: ['ugs', 'hlog', 'ulg'],
          },
        ],
        multiple: false,
      });
      if (typeof selected !== 'string') return;

      const kind = fileKind(selected);
      if (!kind) {
        throw new Error('Unsupported file type. Select a .ugs, .hlog, or .ulg file.');
      }

      if (kind === 'ugs') {
        const result = await openSessionArchivePath(selected);
        appendAppLog({
          level: 'info',
          scope: `session:${result.sessionId}`,
          message: `Opened UGS: ${result.name}`,
        });
        onOpened?.(result.sessionId);
        showToast({
          tone: 'success',
          title: 'Session archive opened',
          message: result.name,
        });
        return;
      }

      const id = crypto.randomUUID();
      const name = selected.split(/[/\\]/).pop() ?? selected;
      const config: SessionConfig = {
        id,
        name,
        transport: {
          kind: 'file',
          path: selected,
          readOnly: true,
        },
        parser: { id: kind },
      };

      await createSession(config);
      addSession(config);
      setActiveSession(id);
      setSessionStatusLocally(id, 'loading');
      await connectSession(id);
      onOpened?.(id);
      appendAppLog({
        level: 'info',
        scope: kind,
        message: `Opened ${kind.toUpperCase()} file: ${name}`,
      });
      showToast({
        tone: 'success',
        title: `${kind.toUpperCase()} document opened`,
        message: name,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error('Failed to open file:', e);
      appendAppLog({ level: 'error', scope: 'file', message: `Failed to open file: ${message}` });
      showToast({ tone: 'error', title: 'Could not open file', message });
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleOpen()}
      className={className}
      title="Open a .ugs, .hlog, or .ulg file"
    >
      <FolderOpen size={14} />
      {label}
    </button>
  );
}
