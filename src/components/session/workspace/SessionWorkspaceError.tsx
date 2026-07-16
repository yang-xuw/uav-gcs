interface Props {
  message: string | null;
  onDismiss: () => void;
}

export default function SessionWorkspaceError({ message, onDismiss }: Props) {
  if (!message) return null;

  return (
    <div className="mx-3 mt-2 flex items-center justify-between rounded border border-red-700 bg-red-900/40 px-3 py-2 text-xs text-red-300">
      <span className="truncate">{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        className="ml-2 shrink-0 text-red-400 hover:text-red-200"
        title="Dismiss error"
      >
        ×
      </button>
    </div>
  );
}

