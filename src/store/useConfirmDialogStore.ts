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

interface ConfirmDialogState {
  current: PendingConfirmation | null;
}

const queue: PendingConfirmation[] = [];

export const useConfirmDialogStore = create<ConfirmDialogState>(() => ({
  current: null,
}));

function showNextConfirmation() {
  if (useConfirmDialogStore.getState().current || queue.length === 0) return;
  useConfirmDialogStore.setState({ current: queue.shift() ?? null });
}

export function requestConfirmation(options: ConfirmationOptions): Promise<boolean> {
  return new Promise((resolve) => {
    queue.push({ ...options, id: crypto.randomUUID(), resolve });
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

