import type { StateCreator } from 'zustand';
import { EMPTY_PLOT_PANEL_UI_STATE } from './defaults';
import type { SessionState } from './types';

type Actions = Pick<SessionState,
  'setSessionActivePanel'
  | 'openSessionDynamicPanel'
  | 'closeSessionDynamicPanel'
  | 'updatePlotUi'
>;

export const createWorkspaceSlice: StateCreator<SessionState, [], [], Actions> = (set) => ({
  setSessionActivePanel: (sessionId, panel) =>
    set((s) => ({
      activePanelBySession: { ...s.activePanelBySession, [sessionId]: panel },
    })),
  openSessionDynamicPanel: (sessionId, panel) =>
    set((s) => {
      const current = s.dynamicPanelsBySession[sessionId] ?? [];
      return {
        dynamicPanelsBySession: current.includes(panel)
          ? s.dynamicPanelsBySession
          : {
            ...s.dynamicPanelsBySession,
            [sessionId]: [...current, panel],
          },
        activePanelBySession: { ...s.activePanelBySession, [sessionId]: panel },
      };
    }),
  closeSessionDynamicPanel: (sessionId, panel) =>
    set((s) => ({
      dynamicPanelsBySession: {
        ...s.dynamicPanelsBySession,
        [sessionId]: (s.dynamicPanelsBySession[sessionId] ?? []).filter(
          (item) => item !== panel,
        ),
      },
    })),
  updatePlotUi: (sessionId, updater) =>
    set((s) => {
      const current = s.plotUiBySession[sessionId] ?? EMPTY_PLOT_PANEL_UI_STATE;
      const next =
        typeof updater === 'function' ? updater(current) : updater;
      if (next === current) return {};
      return {
        plotUiBySession: { ...s.plotUiBySession, [sessionId]: next },
      };
    })
});
