import { create } from 'zustand';

export type ToastTone = 'success' | 'info' | 'warning' | 'error';

export interface ToastMessage {
  id: string;
  title: string;
  message?: string;
  tone: ToastTone;
  durationMs: number;
}

interface ToastInput {
  title: string;
  message?: string;
  tone?: ToastTone;
  durationMs?: number;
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

