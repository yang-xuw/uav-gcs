import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Layers, Minus, Moon, Square, Sun, X } from 'lucide-react';
import type { AppTheme } from '../services/theme';

interface Props {
  theme: AppTheme;
  onToggleTheme: () => void;
  closeWarning?: string;
}

export default function AppTitleBar({
  theme,
  onToggleTheme,
  closeWarning,
}: Props) {
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri()) return undefined;

    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlistenResize: (() => void) | undefined;

    const syncMaximizedState = async () => {
      const maximized = await appWindow.isMaximized();
      if (!disposed) setIsWindowMaximized(maximized);
    };

    const setup = async () => {
      await syncMaximizedState();
      const unlisten = await appWindow.onResized(() => {
        void syncMaximizedState();
      });
      if (disposed) {
        unlisten();
      } else {
        unlistenResize = unlisten;
      }
    };

    void setup().catch((error) => {
      console.error('Failed to initialize window controls', error);
    });

    return () => {
      disposed = true;
      unlistenResize?.();
    };
  }, []);

  useEffect(() => {
    if (!isTauri() || !closeWarning) return undefined;

    let disposed = false;
    let unlistenClose: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested((event) => {
        if (!window.confirm(`${closeWarning}\n\nClose anyway?`)) {
          event.preventDefault();
        }
      })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenClose = unlisten;
        }
      })
      .catch((error) => {
        console.error('Failed to register window close guard', error);
      });

    return () => {
      disposed = true;
      unlistenClose?.();
    };
  }, [closeWarning]);

  const minimizeWindow = () => {
    if (!isTauri()) return;
    void getCurrentWindow().minimize().catch((error) => {
      console.error('Failed to minimize window', error);
    });
  };

  const toggleWindowMaximize = () => {
    if (!isTauri()) return;

    const appWindow = getCurrentWindow();
    void appWindow
      .toggleMaximize()
      .then(() => appWindow.isMaximized())
      .then(setIsWindowMaximized)
      .catch((error) => {
        console.error('Failed to toggle window maximize state', error);
      });
  };

  const closeWindow = () => {
    if (!isTauri()) return;
    void getCurrentWindow().close().catch((error) => {
      console.error('Failed to close window', error);
    });
  };

  return (
    <header
      data-tauri-drag-region
      onDoubleClick={(event) => {
        if (!(event.target as HTMLElement).closest('button')) {
          toggleWindowMaximize();
        }
      }}
      className="flex h-11 shrink-0 select-none items-center border-b border-slate-700 bg-slate-800"
    >
      <div
        data-tauri-drag-region
        className="flex h-full items-center gap-2 pl-4 text-sm font-bold text-violet-400"
      >
        <Layers className="pointer-events-none" size={20} />
        <span>
          <span className="pointer-events-none">UAV GCS </span>
          <span className="text-xs font-medium text-slate-500">v2.0</span>
        </span>
      </div>
      <div data-tauri-drag-region className="h-full flex-1" />
      <button
        type="button"
        onClick={onToggleTheme}
        className="flex h-full w-11 items-center justify-center text-slate-400 transition-colors hover:bg-slate-700 hover:text-slate-100"
        title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      >
        {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
      </button>
      <div className="mx-1 h-5 w-px bg-slate-700" />
      <button
        type="button"
        onClick={minimizeWindow}
        className="flex h-full w-11 items-center justify-center text-slate-400 transition-colors hover:bg-slate-700 hover:text-slate-100"
        title="Minimize"
        aria-label="Minimize"
      >
        <Minus size={16} />
      </button>
      <button
        type="button"
        onClick={toggleWindowMaximize}
        className="flex h-full w-11 items-center justify-center text-slate-400 transition-colors hover:bg-slate-700 hover:text-slate-100"
        title={isWindowMaximized ? 'Restore' : 'Maximize'}
        aria-label={isWindowMaximized ? 'Restore' : 'Maximize'}
      >
        {isWindowMaximized ? <Copy size={13} /> : <Square size={13} />}
      </button>
      <button
        type="button"
        onClick={closeWindow}
        className="flex h-full w-12 items-center justify-center text-slate-400 transition-colors hover:bg-red-700 hover:text-slate-50"
        title="Close"
        aria-label="Close"
      >
        <X size={17} />
      </button>
    </header>
  );
}
