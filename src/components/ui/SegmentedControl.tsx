interface Option<T extends string> {
  value: T;
  label: string;
}

interface Props<T extends string> {
  value: T;
  options: ReadonlyArray<Option<T>>;
  onChange: (value: T) => void;
  /** Accessible name for the group. */
  label: string;
  /** Stretch options to equal widths across the available space. */
  fill?: boolean;
}

/** Recessed single-choice control shared by settings and dialogs. */
export default function SegmentedControl<T extends string>({ value, options, onChange, label, fill = false }: Props<T>) {
  return (
    <div role="group" aria-label={label}
      className={`${fill ? 'flex w-full' : 'inline-flex'} rounded-lg border border-slate-700 bg-slate-950 p-0.5`}>
      {options.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(option.value)}
            className={`h-7 truncate rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-500 ${fill ? 'min-w-0 flex-1' : ''} ${selected
              ? 'bg-slate-700 text-slate-100'
              : 'text-slate-500 hover:text-slate-300'
              }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
