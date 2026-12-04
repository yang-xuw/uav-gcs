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
export const loadPx4ShellPanel = cachedLoader(() => import('../mavlink/px4/Px4ShellPanel'));
export const loadSessionLogPanel = cachedLoader(() => import('../SessionLogPanel'));
export const loadDecodedMessagesPanel = cachedLoader(() => import('../DecodedMessagesPanel'));
export const loadPlotPanel = cachedLoader(() => import('../PlotPanel'));
export const loadProtocolPanelHost = cachedLoader(() => import('../ProtocolPanelHost'));
export const loadMavlinkParameterPanel = cachedLoader(() => import('../mavlink/MavlinkParameterPanel'));
export const loadLogParameterPanel = cachedLoader(() => import('../parameters/LogParameterPanel'));
export const loadHammerTuningPanel = cachedLoader(() => import('../mavlink/hammer/HammerTuningPanel'));
export const loadHammerRadioPanel = cachedLoader(() => import('../mavlink/hammer/HammerRadioPanel'));
export const loadHammerActuatorPanel = cachedLoader(() => import('../mavlink/hammer/HammerActuatorPanel'));
export const loadMavlinkLogBrowserPanel = cachedLoader(
  () => import('../mavlink/common/MavlinkLogBrowserPanel'),
);
export const loadMavlinkFlightPanel = cachedLoader(
  () => import('../mavlink/common/MavlinkFlightPanel'),
);

export const preloadIoPanel = createPreloader(loadIoPanel);
export const preloadTerminalPanel = createPreloader(loadTerminalPanel);
export const preloadPx4ShellPanel = createPreloader(loadPx4ShellPanel);
export const preloadSessionLogPanel = createPreloader(loadSessionLogPanel);
export const preloadDecodedMessagesPanel = createPreloader(loadDecodedMessagesPanel);
export const preloadPlotPanel = createPreloader(loadPlotPanel);
export const preloadProtocolPanelHost = createPreloader(loadProtocolPanelHost);
export const preloadMavlinkParameterPanel = createPreloader(loadMavlinkParameterPanel);
export const preloadLogParameterPanel = createPreloader(loadLogParameterPanel);
export const preloadHammerTuningPanel = createPreloader(loadHammerTuningPanel);
export const preloadHammerRadioPanel = createPreloader(loadHammerRadioPanel);
export const preloadHammerActuatorPanel = createPreloader(loadHammerActuatorPanel);
export const preloadMavlinkLogBrowserPanel = createPreloader(loadMavlinkLogBrowserPanel);
export const preloadMavlinkFlightPanel = createPreloader(loadMavlinkFlightPanel);
