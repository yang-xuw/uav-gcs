import type { ReactNode } from 'react';

/** Icon-only actions in configuration toolbars (refresh, more options). */
export const CONFIGURATION_ICON_BUTTON = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-800 hover:text-slate-200 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-500 disabled:opacity-40 disabled:hover:bg-transparent';

interface Props {
  /** Live page state: progress, read status, or why saving is unavailable. */
  status?: ReactNode;
  /** Right-aligned actions, ending with the primary Save action. */
  children: ReactNode;
}

/**
 * Single-row toolbar shared by the Hammer configuration pages. The session tab already
 * names the page, so the toolbar carries state and actions instead of a second title.
 */
export default function ConfigurationToolbar({ status, children }: Props) {
  return (
    <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-slate-800 bg-slate-900 px-4 py-1.5">
      <div role="status" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-slate-400">{status}</div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">{children}</div>
    </header>
  );
}
