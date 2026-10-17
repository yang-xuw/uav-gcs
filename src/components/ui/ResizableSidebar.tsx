import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  normalizeSidebarWidth,
} from '../../services/appPreferences';

interface Props {
  width: number;
  onWidthChange: (width: number) => void;
  children: ReactNode;
}

export default function ResizableSidebar({ width, onWidthChange, children }: Props) {
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const [draftWidth, setDraftWidth] = useState<number | null>(null);
  const drag = useRef<{ pointerId: number; startX: number; startWidth: number; width: number; } | null>(null);
  const maxWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.floor(viewportWidth * 0.4)));
  const clamp = (value: number) => Math.min(maxWidth, normalizeSidebarWidth(value));
  const displayedWidth = clamp(draftWidth ?? width);
  const resizing = draftWidth !== null;

  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    if (!resizing) return;
    const { cursor, userSelect } = document.body.style;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
    };
  }, [resizing]);

  const endDrag = (event: PointerEvent<HTMLDivElement>, commit: boolean) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    setDraftWidth(null);
    if (current && commit) onWidthChange(clamp(current.width));
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div className="relative flex min-h-0 shrink-0 flex-col bg-slate-900/70" style={{ width: displayedWidth }}>
      {children}
      <div
        role="separator"
        aria-label="Resize resource sidebar"
        aria-orientation="vertical"
        aria-valuemin={MIN_SIDEBAR_WIDTH}
        aria-valuemax={maxWidth}
        aria-valuenow={displayedWidth}
        aria-valuetext={`${displayedWidth} pixels`}
        tabIndex={0}
        title="Drag to resize; use arrow keys; double-click to reset"
        onPointerDown={event => {
          if (event.button !== 0 || drag.current) return;
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = {
            pointerId: event.pointerId,
            startX: event.clientX,
            startWidth: displayedWidth,
            width: displayedWidth,
          };
          setDraftWidth(displayedWidth);
        }}
        onPointerMove={event => {
          if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const next = clamp(drag.current.startWidth + event.clientX - drag.current.startX);
          drag.current.width = next;
          setDraftWidth(next);
        }}
        onPointerUp={event => endDrag(event, true)}
        onPointerCancel={event => endDrag(event, false)}
        onLostPointerCapture={event => endDrag(event, false)}
        onDoubleClick={() => onWidthChange(clamp(DEFAULT_SIDEBAR_WIDTH))}
        onKeyDown={event => {
          const step = event.shiftKey ? 32 : 8;
          const values: Record<string, number> = {
            ArrowLeft: displayedWidth - step, ArrowRight: displayedWidth + step,
            Home: MIN_SIDEBAR_WIDTH, End: maxWidth,
          };
          if (values[event.key] === undefined) return;
          event.preventDefault();
          onWidthChange(clamp(values[event.key]));
        }}
        className="group absolute inset-y-0 -right-1 z-30 w-2 cursor-col-resize touch-none outline-none"
      >
        <span className={`mx-auto block h-full w-0.5 transition-colors ${resizing
          ? 'bg-emerald-500' : 'bg-transparent group-hover:bg-emerald-500 group-focus-visible:bg-emerald-500'}`} />
      </div>
    </div>
  );
}
