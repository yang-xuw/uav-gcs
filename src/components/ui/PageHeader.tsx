import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

type HeaderTone = 'neutral' | 'amber' | 'cyan' | 'emerald';

interface Props {
  icon: LucideIcon;
  title: string;
  description: string;
  tone?: HeaderTone;
  actions?: ReactNode;
}

const TONE_CLASSES: Record<HeaderTone, string> = {
  neutral: 'bg-slate-900 text-slate-400',
  amber: 'bg-amber-950/50 text-amber-300',
  cyan: 'bg-cyan-950/50 text-cyan-300',
  emerald: 'bg-emerald-950/50 text-emerald-300',
};

export default function PageHeader({
  icon: Icon,
  title,
  description,
  tone = 'neutral',
  actions,
}: Props) {
  return (
    <header className="flex min-h-[76px] shrink-0 items-center justify-between gap-4 border-b border-slate-800 bg-slate-950 px-6 py-4 max-[640px]:items-start max-[640px]:px-4">
      <div className="flex min-w-0 items-center gap-4">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${TONE_CLASSES[tone]}`}>
          <Icon size={19} />
        </span>
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold text-slate-100">{title}</h1>
          <p className="mt-0.5 truncate text-xs text-slate-500 max-[640px]:whitespace-normal">{description}</p>
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-3 max-[640px]:flex-col max-[640px]:items-end">{actions}</div>}
    </header>
  );
}
