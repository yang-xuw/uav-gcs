import type { PlotPanelUiState } from '../../models/plot';

export function pausePlotUiCharts(ui: PlotPanelUiState): PlotPanelUiState {
  if (ui.charts.length === 0) {
    return ui;
  }
  let changed = false;
  const charts = ui.charts.map((chart) => {
    const viewState = chart.viewState ?? {
      x: null,
      y: null,
      xManuallyAdjusted: false,
    };
    const shouldResetX = viewState.x !== null || viewState.xManuallyAdjusted;
    if (chart.paused && !shouldResetX) return chart;

    changed = true;
    return {
      ...chart,
      paused: true,
      viewState: {
        ...viewState,
        x: null,
        xManuallyAdjusted: false,
      },
    };
  });

  if (!changed) return ui;
  return {
    ...ui,
    charts,
  };
}
