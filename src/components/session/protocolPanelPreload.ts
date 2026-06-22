const loadMavlinkFlightPanel = (() => {
  let promise: Promise<typeof import('./mavlink/MavlinkFlightPanel')> | null = null;
  return () => {
    promise ??= import('./mavlink/MavlinkFlightPanel');
    return promise;
  };
})();

export { loadMavlinkFlightPanel };

export function preloadProtocolPanels(): void {
  void loadMavlinkFlightPanel().catch(() => {});
}
