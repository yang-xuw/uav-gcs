import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

interface Props {
  start: ReactNode;
  end: ReactNode;
  value: number;
  onValueChange: (value: number) => void;
  separatorLabel: string;
  min?: number;
  max?: number;
  resetValue?: number;
  keyboardStep?: number;
  gapPixels?: number;
  className?: string;
  startClassName?: string;
  endClassName?: string;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export default function SplitPane({
  start,
  end,
  value,
  onValueChange,
  separatorLabel,
  min = 30,
  max = 70,
  resetValue = 50,
  keyboardStep = 2,
  gapPixels = 8,
  className = '',
  startClassName = '',
  endClassName = '',
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isResizing, setIsResizing] = useState(false);

  const updateValue = useCallback((clientX: number) => {
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const availableWidth = rect.width - gapPixels;
    if (availableWidth <= 0) return;

    const startWidth = clientX - rect.left - gapPixels / 2;
    onValueChange(clamp((startWidth / availableWidth) * 100, min, max));
  }, [gapPixels, max, min, onValueChange]);

  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsResizing(true);
    updateValue(event.clientX);
  }, [updateValue]);

  const handlePointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    updateValue(event.clientX);
  }, [updateValue]);

  const handlePointerEnd = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setIsResizing(false);
  }, []);

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = event.key === 'ArrowLeft' ? -keyboardStep : keyboardStep;
    onValueChange(clamp(value + delta, min, max));
  }, [keyboardStep, max, min, onValueChange, value]);

  return (
    <div ref={containerRef} className={`flex items-stretch ${className}`}>
      <div
        className={`min-w-0 basis-0 ${startClassName}`}
        style={{ flexGrow: value }}
      >
        {start}
      </div>

      <div
        role="separator"
        aria-label={separatorLabel}
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.round(value)}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onDoubleClick={() => onValueChange(clamp(resetValue, min, max))}
        onKeyDown={handleKeyDown}
        className="group relative z-30 w-2 shrink-0 cursor-col-resize touch-none outline-none"
        title="Drag to resize columns; double-click to reset"
      >
        <div
          className={`mx-auto h-full w-px transition-colors ${
            isResizing
              ? 'bg-emerald-400'
              : 'bg-slate-700 group-hover:bg-emerald-500 group-focus-visible:bg-emerald-400'
          }`}
        />
      </div>

      <div
        className={`min-w-0 basis-0 ${endClassName}`}
        style={{ flexGrow: 100 - value }}
      >
        {end}
      </div>
    </div>
  );
}

