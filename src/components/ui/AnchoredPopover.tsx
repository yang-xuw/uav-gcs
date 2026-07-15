import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

interface Props {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  children: ReactNode;
  width?: number;
  maxHeight?: number;
  className?: string;
}

const VIEWPORT_PADDING = 8;
const ANCHOR_GAP = 4;

const AnchoredPopover = forwardRef<HTMLDivElement, Props>(function AnchoredPopover({
  open,
  anchorRef,
  children,
  width,
  maxHeight = 288,
  className = '',
}, ref) {
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' });

  const updatePosition = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;

    const rect = anchor.getBoundingClientRect();
    const popoverWidth = Math.min(
      width ?? rect.width,
      window.innerWidth - VIEWPORT_PADDING * 2,
    );
    const left = Math.min(
      Math.max(VIEWPORT_PADDING, rect.left),
      window.innerWidth - popoverWidth - VIEWPORT_PADDING,
    );
    const availableBelow = window.innerHeight - rect.bottom - ANCHOR_GAP - VIEWPORT_PADDING;
    const availableAbove = rect.top - ANCHOR_GAP - VIEWPORT_PADDING;
    const openAbove = availableBelow < Math.min(maxHeight, 180) && availableAbove > availableBelow;
    const availableHeight = openAbove ? availableAbove : availableBelow;

    setStyle({
      left,
      width: popoverWidth,
      maxHeight: Math.max(48, Math.min(maxHeight, availableHeight)),
      visibility: 'visible',
      ...(openAbove
        ? { bottom: window.innerHeight - rect.top + ANCHOR_GAP }
        : { top: rect.bottom + ANCHOR_GAP }),
    });
  }, [anchorRef, maxHeight, width]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  if (!open) return null;

  return createPortal(
    <div
      ref={ref}
      style={style}
      className={`plot-scrollbar fixed z-[11000] overflow-y-auto ${className}`}
    >
      {children}
    </div>,
    document.body,
  );
});

export default AnchoredPopover;

