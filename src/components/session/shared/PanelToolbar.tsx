import type { ComponentPropsWithoutRef } from 'react';

interface Props extends ComponentPropsWithoutRef<'div'> {
  flush?: boolean;
}

export function PanelToolbar({
  className = '',
  children,
  flush = false,
  ...props
}: Props) {
  return (
    <div
      className={`flex h-9 shrink-0 items-center border-b border-slate-800 bg-slate-900 text-xs ${
        flush ? '' : 'gap-3 px-3'
      } ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function PanelToolbarSpacer() {
  return <div className="min-w-3 flex-1" aria-hidden="true" />;
}
