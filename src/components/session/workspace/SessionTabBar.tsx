import { X } from 'lucide-react';
import type {
  MavlinkToolPanelTabId,
  SessionPanelTabId,
} from '../../../models/sessionWorkspace';
import {
  getSessionPanelDescriptor,
  preloadSessionPanel,
  type SessionPanelDescriptor,
} from './sessionPanelRegistry';

interface Props {
  label: string;
  activePanel: SessionPanelTabId;
  basePanels: readonly SessionPanelDescriptor[];
  dynamicPanels: readonly MavlinkToolPanelTabId[];
  onSelectPanel: (panel: SessionPanelTabId) => void;
  onCloseDynamicPanel: (panel: MavlinkToolPanelTabId) => void;
}

export default function SessionTabBar({
  label,
  activePanel,
  basePanels,
  dynamicPanels,
  onSelectPanel,
  onCloseDynamicPanel,
}: Props) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="plot-scrollbar-horizontal flex h-11 shrink-0 items-end gap-1 overflow-x-auto overflow-y-hidden border-b border-slate-800 bg-slate-950 px-4"
    >
      {basePanels.map((panel) => (
        <button
          key={panel.id}
          type="button"
          role="tab"
          aria-selected={activePanel === panel.id}
          onClick={() => onSelectPanel(panel.id)}
          onFocus={() => preloadSessionPanel(panel.id)}
          onMouseEnter={() => preloadSessionPanel(panel.id)}
          className={`flex h-10 shrink-0 items-center border-b-2 px-3 text-[13px] font-medium transition-colors ${
            activePanel === panel.id
              ? 'border-emerald-400 text-slate-100'
              : 'border-transparent text-slate-500 hover:border-slate-700 hover:text-slate-300'
          }`}
        >
          {panel.label}
        </button>
      ))}

      {dynamicPanels.map((panelId) => {
        const panel = getSessionPanelDescriptor(panelId);
        const isActive = activePanel === panelId;
        return (
          <div
            key={panelId}
            role="presentation"
            className={`group inline-flex h-10 shrink-0 items-center border-b-2 text-[13px] font-medium transition-colors ${
              isActive
                ? 'border-emerald-400 text-slate-200'
                : 'border-transparent text-slate-500 hover:text-slate-300'
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => onSelectPanel(panelId)}
              onFocus={() => preloadSessionPanel(panelId)}
              onMouseEnter={() => preloadSessionPanel(panelId)}
              className="flex h-full items-center px-3"
            >
              {panel.label}
            </button>
            <button
              type="button"
              onClick={() => onCloseDynamicPanel(panelId)}
              title={`Close ${panel.label}`}
              className="mr-1 inline-flex h-4 w-4 items-center justify-center rounded text-slate-600 transition-colors hover:bg-slate-800 hover:text-slate-200"
            >
              <X size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

