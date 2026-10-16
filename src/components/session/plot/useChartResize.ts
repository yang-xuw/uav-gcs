import { useEffect, useRef, type MouseEvent, type RefObject } from 'react';
import { MIN_CHART_HEIGHT } from './constants';
import type { PlotController } from './PlotController';

export function useChartResize(
  wrapper: RefObject<HTMLDivElement | null>, controller: RefObject<PlotController | null>,
  height: number, commit: (height: number) => void,
) {
  const cleanup = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cleanup.current?.(), []);
  return (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    cleanup.current?.();
    const startY = event.clientY;
    const nextHeight = (event: globalThis.MouseEvent) => Math.max(MIN_CHART_HEIGHT, height + event.clientY - startY);
    const move = (event: globalThis.MouseEvent) => {
      if (wrapper.current) wrapper.current.style.height = `${nextHeight(event)}px`;
      controller.current?.resize(nextHeight(event));
    };
    const up = (event: globalThis.MouseEvent) => {
      cleanup.current?.();
      commit(nextHeight(event));
    };
    cleanup.current = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      cleanup.current = undefined;
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
}
