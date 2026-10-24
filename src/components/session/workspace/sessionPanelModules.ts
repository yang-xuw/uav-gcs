function cachedLoader<Module>(loader: () => Promise<Module>): () => Promise<Module> {
  let promise: Promise<Module> | null = null;
  return () => {
    promise ??= loader();
    return promise;
  };
}

function createPreloader(loader: () => Promise<unknown>): () => void {
  return () => {
    void loader().catch(() => { });
  };
}

export const loadIoPanel = cachedLoader(() => import('../IoPanel'));
export const loadTerminalPanel = cachedLoader(() => import('../TerminalPanel'));
export const loadMavlinkShellPanel = cachedLoader(() => import('../mavlink/MavlinkShellPanel'));
export const loadSessionLogPanel = cachedLoader(() => import('../SessionLogPanel'));
export const loadDecodedMessagesPanel = cachedLoader(() => import('../DecodedMessagesPanel'));
export const loadPlotPanel = cachedLoader(() => import('../PlotPanel'));
export const loadProtocolPanelHost = cachedLoader(() => import('../ProtocolPanelHost'));
export const loadMavlinkParameterPanel = cachedLoader(() => import('../mavlink/MavlinkParameterPanel'));
export const loadMavlinkTuningPanel = cachedLoader(() => import('../mavlink/MavlinkTuningPanel'));
export const loadMavlinkRadioPanel = cachedLoader(() => import('../mavlink/MavlinkRadioPanel'));
export const loadMavlinkActuatorPanel = cachedLoader(() => import('../mavlink/MavlinkActuatorPanel'));
export const loadMavlinkLogBrowserPanel = cachedLoader(
  () => import('../mavlink/MavlinkLogBrowserPanel'),
);
export const loadMavlinkFlightPanel = cachedLoader(
  () => import('../mavlink/MavlinkFlightPanel'),
);

export const preloadIoPanel = createPreloader(loadIoPanel);
export const preloadTerminalPanel = createPreloader(loadTerminalPanel);
export const preloadMavlinkShellPanel = createPreloader(loadMavlinkShellPanel);
export const preloadSessionLogPanel = createPreloader(loadSessionLogPanel);
export const preloadDecodedMessagesPanel = createPreloader(loadDecodedMessagesPanel);
export const preloadPlotPanel = createPreloader(loadPlotPanel);
export const preloadProtocolPanelHost = createPreloader(loadProtocolPanelHost);
export const preloadMavlinkParameterPanel = createPreloader(loadMavlinkParameterPanel);
export const preloadMavlinkTuningPanel = createPreloader(loadMavlinkTuningPanel);
export const preloadMavlinkRadioPanel = createPreloader(loadMavlinkRadioPanel);
export const preloadMavlinkActuatorPanel = createPreloader(loadMavlinkActuatorPanel);
export const preloadMavlinkLogBrowserPanel = createPreloader(loadMavlinkLogBrowserPanel);
export const preloadMavlinkFlightPanel = createPreloader(loadMavlinkFlightPanel);
