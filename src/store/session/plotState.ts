import type { PlotPanelUiState } from '../../models/plot';

export function pausePlotUiCharts(ui: PlotPanelUiState): PlotPanelUiState {
  let changed = Boolean(ui.analysis?.followLive);
  const charts = ui.charts.map((chart) => {
    const viewState = chart.viewState ?? {
      x: null,
      y: null,
      xManuallyAdjusted: false,
    };
    const shouldResetX = viewState.x !== null || viewState.xManuallyAdjusted;
    if (chart.paused && !shouldResetX && !chart.spatial?.followLive) return chart;

    changed = true;
    return {
      ...chart,
      paused: true,
      ...(chart.spatial ? { spatial: { ...chart.spatial, followLive: false } } : {}),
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
    ...(ui.analysis ? { analysis: { ...ui.analysis, followLive: false } } : {}),
  };
}
