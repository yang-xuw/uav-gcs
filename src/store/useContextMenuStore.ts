import { create } from 'zustand';

export interface ContextMenuItem {
  id: string;
  label: string;
  disabled?: boolean;
  separatorBefore?: boolean;
  action: () => void | Promise<void>;
}

export interface ContextMenu {
  id: string;
  x: number;
  y: number;
  owner: HTMLElement;
  returnFocus: HTMLElement | null;
  preserveFocus: boolean;
  selection: Range[];
  items: ContextMenuItem[];
}

interface ContextMenuState {
  menu: ContextMenu | null;
  open: (menu: ContextMenu) => void;
  close: () => void;
}

export const useContextMenuStore = create<ContextMenuState>(set => ({
  menu: null,
  open: menu => set({ menu }),
  close: () => set({ menu: null }),
}));
