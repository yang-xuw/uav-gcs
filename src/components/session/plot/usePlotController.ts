import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PlotChartConfig } from '../../../models/plot';
import { THEME_CHANGE_EVENT } from '../../../services/theme';
import type { IndexedQueryState } from './IndexedPlotSource';
import { PlotController } from './PlotController';
import type { PlotInput } from './runtime';
import { readPlotTheme } from './theme';
import type { CursorInfo } from './types';

export function usePlotController(input: PlotInput, onConfigChange: (config: PlotChartConfig) => void) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const plotHostRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<PlotController | null>(null);
  const latest = useRef({ input, onConfigChange });
  const [cursorInfo, setCursorInfo] = useState<CursorInfo | null>(null);
  const [indexed, setIndexed] = useState<IndexedQueryState>({ response: null, loading: false, error: null });
  const [plotTheme, setPlotTheme] = useState(readPlotTheme);

  useLayoutEffect(() => {
    latest.current = { input, onConfigChange };
    controllerRef.current?.update(input);
  }, [input, onConfigChange]);

  useEffect(() => {
    if (!wrapperRef.current || !plotHostRef.current) return;
    const controller = new PlotController(wrapperRef.current, plotHostRef.current, latest.current.input, {
      cursor: setCursorInfo,
      indexed: setIndexed,
      config: config => latest.current.onConfigChange(config),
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

  return { wrapperRef, plotHostRef, controllerRef, cursorInfo, indexed, plotTheme };
}
