import { useLayoutEffect, useRef, useState } from 'react';
import type { PlotFieldOption } from '../../../models/plot';
import { fmtNumber } from './format';
import type { CursorInfo } from './types';

export default function PlotTooltip({ cursorInfo, xAxisField, decimalPlaces }: {
  cursorInfo: CursorInfo | null;
  xAxisField: PlotFieldOption | null;
  decimalPlaces: number;
}) {
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [tooltipWidth, setTooltipWidth] = useState(0);
  const hasCursorInfo = cursorInfo !== null;

  useLayoutEffect(() => {
    const tooltip = tooltipRef.current;
    if (!tooltip) return;

    const updateWidth = () => {
      const nextWidth = tooltip.getBoundingClientRect().width;
      setTooltipWidth((currentWidth) =>
        Math.abs(currentWidth - nextWidth) < 0.5 ? currentWidth : nextWidth,
      );
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(tooltip);
    return () => observer.disconnect();
  }, [hasCursorInfo]);

  const containerWidth = cursorInfo?.containerWidth ?? 480;
  const tooltipMaxWidth = Math.max(0, containerWidth - 24);
  const gap = 24;
  const tooltipLeft = cursorInfo
    ? cursorInfo.left + tooltipWidth + gap > containerWidth
      ? Math.max(0, cursorInfo.left - tooltipWidth - gap)
      : cursorInfo.left + gap
    : 0;
  const tooltipTop = cursorInfo?.top ?? 0;

  return <>
    {cursorInfo?.values.map((entry) => (
      <span
        key={`cursor-marker-${entry.key}`}
        className="pointer-events-none absolute z-20 block h-1.5 w-1.5 rounded-full shadow-sm"
        style={{
          left: entry.markerLeft,
          top: entry.markerTop,
          backgroundColor: entry.color,
          transform: 'translate(-50%, -50%)',
        }}
      />
    ))}

    {cursorInfo && (
      <div
        ref={tooltipRef}
        className="pointer-events-none absolute z-10 box-border flex w-max flex-wrap items-center gap-3 whitespace-nowrap rounded border border-slate-600 bg-slate-900/95 px-2 py-1 font-mono text-[10px] shadow-lg"
        style={{ left: tooltipLeft, top: tooltipTop, maxWidth: tooltipMaxWidth }}
      >
        <span
          className="shrink-0 text-right text-slate-400 tabular-nums"
          style={{ minWidth: `${cursorInfo.timeWidthCh}ch` }}
        >
          {xAxisField ? 'x=' : 't='}
          {fmtNumber(cursorInfo.x, decimalPlaces)}
          {xAxisField?.unit ?? (xAxisField ? '' : 's')}
        </span>
        {cursorInfo.values.map((entry) => (
          <span
            key={entry.key}
            className="grid shrink-0 items-center gap-1 text-slate-300"
            style={{
              gridTemplateColumns: `0.75rem ${entry.labelWidthCh}ch ${entry.valueWidthCh}ch`,
            }}
          >
            <span
              className="inline-block h-0.5 w-3 shrink-0 rounded"
              style={{ backgroundColor: entry.color }}
            />
            <span>{entry.label}=</span>
            <span className="text-right tabular-nums">
              {fmtNumber(entry.value, decimalPlaces)}{entry.unit ?? ''}
            </span>
          </span>
        ))}
      </div>
    )}

  </>;
}
