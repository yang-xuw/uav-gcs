import { create } from 'zustand';

export type ConfirmationTone = 'default' | 'warning' | 'danger';

export interface ConfirmationOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmationTone;
}

interface PendingConfirmation extends ConfirmationOptions {
  id: string;
  resolve: (confirmed: boolean) => void;
}

interface QueuedConfirmation {
  options: ConfirmationOptions;
  resolve: (confirmed: boolean) => void;
}

interface ConfirmDialogState {
  current: PendingConfirmation | null;
}

const queue: QueuedConfirmation[] = [];

export const useConfirmDialogStore = create<ConfirmDialogState>(() => ({
  current: null,
}));

function showNextConfirmation() {
  if (useConfirmDialogStore.getState().current || queue.length === 0) return;
  const next = queue.shift();
  if (!next) return;
  useConfirmDialogStore.setState({
    current: {
      id: crypto.randomUUID(),
      ...next.options,
      resolve: next.resolve,
    },
  });
}

export function requestConfirmation(options: ConfirmationOptions): Promise<boolean> {
  return new Promise((resolve) => {
    queue.push({ options, resolve });
    showNextConfirmation();
  });
}

export function settleConfirmation(confirmed: boolean) {
  const current = useConfirmDialogStore.getState().current;
  if (!current) return;
  useConfirmDialogStore.setState({ current: null });
  current.resolve(confirmed);
  queueMicrotask(showNextConfirmation);
}

