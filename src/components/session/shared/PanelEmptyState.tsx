import type { ReactNode } from 'react';

interface Props {
  children: ReactNode;
  className?: string;
}

export default function PanelEmptyState({ children, className = '' }: Props) {
  return (
    <div
      className={`flex h-full items-center justify-center px-4 text-center text-xs text-slate-600 ${className}`}
    >
      {children}
    </div>
  );
}

