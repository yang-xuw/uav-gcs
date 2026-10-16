import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen } from 'lucide-react';
import { documentExtensions } from '../../models/sessionSource';
import { availableDocumentParsers, openDocumentPath } from '../../services/openDocument';
import { appendAppLog } from '../../store/useAppLogStore';
import { showToast } from '../../store/useToastStore';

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
  const handleOpen = async () => {
    try {
      const parsers = await availableDocumentParsers();
      const selected = await open({
        title: 'Open',
        filters: [
          {
            name: 'UAV GCS Files',
            extensions: documentExtensions(parsers),
          },
        ],
        multiple: false,
      });
      if (typeof selected !== 'string') return;
      const result = await openDocumentPath(selected);
      onOpened?.(result.sessionId);
      showToast({
        tone: 'success',
        title: result.kind === 'ugs' ? 'Session archive opened' : `${result.kind.toUpperCase()} document opened`,
        message: result.name,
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
      title="Open a session archive or device log"
    >
      <FolderOpen size={14} />
      {label}
    </button>
  );
}
