import { create } from 'zustand';

export type ToastTone = 'success' | 'info' | 'warning' | 'error';

interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastMessage {
  id: string;
  title: string;
  message?: string;
  tone: ToastTone;
  durationMs: number;
  action?: ToastAction;
}

interface ToastInput {
  title: string;
  message?: string;
  tone?: ToastTone;
  durationMs?: number;
  action?: ToastAction;
}

interface ToastState {
  messages: ToastMessage[];
  push: (input: ToastInput) => void;
  dismiss: (id: string) => void;
}

export const useToastStore = create<ToastState>((set) => ({
  messages: [],

  push: (input) => set((state) => ({
    messages: [
      ...state.messages,
      {
        id: crypto.randomUUID(),
        title: input.title,
        message: input.message,
        tone: input.tone ?? 'info',
        durationMs: input.durationMs ?? (input.tone === 'error' ? 7000 : 4500),
        action: input.action,
      },
    ].slice(-4),
  })),

  dismiss: (id) => set((state) => ({
    messages: state.messages.filter((message) => message.id !== id),
  })),
}));

export function showToast(input: ToastInput) {
  useToastStore.getState().push(input);
}

