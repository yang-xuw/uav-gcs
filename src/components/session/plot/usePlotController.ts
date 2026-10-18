import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PlotChartConfig } from '../../../models/plot';
import { THEME_CHANGE_EVENT } from '../../../services/theme';
import { PlotController } from './PlotController';
import type { PlotInput } from './runtime';
import { readPlotTheme } from './theme';
import type { CursorInfo } from './types';
import type { PlotAxisRange } from '../../../models/plot';

export function usePlotController(input: PlotInput, onConfigChange: (config: PlotChartConfig) => void, onMeasurement?: (range: PlotAxisRange) => void) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const plotHostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<PlotController | null>(null);
  const latest = useRef({ input, onConfigChange, onMeasurement });
  const [cursorInfo, setCursorInfo] = useState<CursorInfo | null>(null);
  const [plotTheme, setPlotTheme] = useState(readPlotTheme);

  useLayoutEffect(() => {
    latest.current = { input, onConfigChange, onMeasurement };
    controllerRef.current?.update(input);
  }, [input, onConfigChange, onMeasurement]);

  useEffect(() => {
    if (!wrapperRef.current || !plotHostRef.current) return;
    const controller = new PlotController(wrapperRef.current, plotHostRef.current, latest.current.input, {
      cursor: setCursorInfo,
      config: config => latest.current.onConfigChange(config),
      measurement: range => latest.current.onMeasurement?.(range),
    });
    controllerRef.current = controller;
    const onThemeChange = () => {
      setPlotTheme(readPlotTheme());
      controller.changeTheme();
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
      controllerRef.current = null;
      controller.dispose();
    };
  }, []);

  return { wrapperRef, plotHostRef, controllerRef, cursorInfo, plotTheme };
}
