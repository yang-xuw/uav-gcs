import type { ComponentType } from 'react';
import type { ParserCapabilities, SessionConfig } from '../../../models/session';
import { isSessionArchiveConfig } from '../../../models/sessionSource';
import type {
  BaseSessionPanelTabId,
  MavlinkToolPanelTabId,
  SessionPanelTabId,
} from '../../../models/sessionWorkspace';
import {
  preloadDecodedMessagesPanel,
  preloadIoPanel,
  preloadMavlinkFlightPanel,
  preloadMavlinkLogBrowserPanel,
  preloadMavlinkParameterPanel,
  preloadLogParameterPanel,
  preloadHammerActuatorPanel,
  preloadHammerRadioPanel,
  preloadHammerTuningPanel,
  preloadPx4ShellPanel,
  preloadPlotPanel,
  preloadProtocolPanelHost,
  preloadSessionLogPanel,
  preloadTerminalPanel,
} from './sessionPanelModules';
import {
  DecodedSessionPanel,
  EventSessionPanel,
  IoSessionPanel,
  MavlinkFlightProtocolPanel,
  MavlinkLogBrowserSessionPanel,
  MavlinkParameterSessionPanel,
  LogParameterSessionPanel,
  HammerActuatorSessionPanel,
  HammerRadioSessionPanel,
  HammerTuningSessionPanel,
  Px4ShellSessionPanel,
  PlotSessionPanel,
  ProtocolSessionPanel,
  TerminalSessionPanel,
} from './sessionPanelViews';

export type {
  BaseSessionPanelTabId,
  MavlinkToolPanelTabId,
  SessionPanelTabId
} from '../../../models/sessionWorkspace';

const PANEL_PRELOAD_TIMEOUT_MS = 1500;
const PANEL_PRELOAD_FALLBACK_DELAY_MS = 120;

export interface SessionPanelRenderProps {
  sessionId: string;
  onOpenPanel?: (panel: MavlinkToolPanelTabId) => void;
}

export interface SessionPanelAvailabilityContext {
  config: SessionConfig;
  capabilities: ParserCapabilities | null;
}

export interface SessionPanelDescriptor {
  id: SessionPanelTabId;
  label: string;
  kind: 'base' | 'dynamic';
  isAvailable: (context: SessionPanelAvailabilityContext) => boolean;
  preload: () => void;
  Component: ComponentType<SessionPanelRenderProps>;
}

interface ProtocolPanelDescriptor {
  id: string;
  preload: () => void;
  Component: ComponentType<SessionPanelRenderProps>;
}

const PROTOCOL_PANEL_REGISTRY: Record<string, ProtocolPanelDescriptor> = {
  'mavlink-flight': {
    id: 'mavlink-flight',
    preload: preloadMavlinkFlightPanel,
    Component: MavlinkFlightProtocolPanel,
  },
};

function preloadProtocolPanels(): void {
  for (const panel of Object.values(PROTOCOL_PANEL_REGISTRY)) {
    panel.preload();
  }
}

function preloadProtocolHostAndPanels(): void {
  preloadProtocolPanelHost();
  preloadProtocolPanels();
}

const BASE_SESSION_PANELS: Array<SessionPanelDescriptor & { id: BaseSessionPanelTabId; }> = [
  {
    id: 'terminal',
    label: 'Terminal',
    kind: 'base',
    isAvailable: ({ config }) => config.parser.id === 'terminal',
    preload: preloadTerminalPanel,
    Component: TerminalSessionPanel,
  },
  {
    id: 'protocol',
    label: 'Overview',
    kind: 'base',
    isAvailable: ({ config, capabilities }) => (
      config.parser.id !== 'terminal' && Boolean(capabilities?.protocolPanel)
    ),
    preload: preloadProtocolHostAndPanels,
    Component: ProtocolSessionPanel,
  },
  {
    id: 'decoded',
    label: 'Messages',
    kind: 'base',
    isAvailable: ({ config, capabilities }) => (
      config.parser.id !== 'terminal' && Boolean(capabilities?.decodedView)
    ),
    preload: preloadDecodedMessagesPanel,
    Component: DecodedSessionPanel,
  },
  {
    id: 'plot',
    label: 'Plots',
    kind: 'base',
    isAvailable: ({ config, capabilities }) => (
      config.parser.id !== 'terminal' && Boolean(capabilities?.numericChannels)
    ),
    preload: preloadPlotPanel,
    Component: PlotSessionPanel,
  },
  {
    id: 'log-params',
    label: 'Parameters',
    kind: 'base',
    isAvailable: ({ config }) => config.parser.id === 'hlg' && config.transport.kind === 'file',
    preload: preloadLogParameterPanel,
    Component: LogParameterSessionPanel,
  },
  {
    id: 'io',
    label: 'Console',
    kind: 'base',
    isAvailable: ({ config }) => (
      config.parser.id !== 'terminal'
      && (config.transport.kind !== 'file' || isSessionArchiveConfig(config))
    ),
    preload: preloadIoPanel,
    Component: IoSessionPanel,
  },
  {
    id: 'logs',
    label: 'Events',
    kind: 'base',
    isAvailable: ({ config }) => config.parser.id !== 'terminal',
    preload: preloadSessionLogPanel,
    Component: EventSessionPanel,
  },
];

const DYNAMIC_SESSION_PANELS: Array<
  SessionPanelDescriptor & { id: MavlinkToolPanelTabId; }
> = [
    {
      id: 'mavlink-params',
      label: 'Parameters',
      kind: 'dynamic',
      isAvailable: ({ config }) => config.parser.id === 'mavlink',
      preload: preloadMavlinkParameterPanel,
      Component: MavlinkParameterSessionPanel,
    },
    {
      id: 'mavlink-actuator',
      label: 'Actuator',
      kind: 'dynamic',
      isAvailable: ({ config }) => config.parser.id === 'mavlink' && config.transport.kind !== 'file',
      preload: preloadHammerActuatorPanel,
      Component: HammerActuatorSessionPanel,
    },
    {
      id: 'mavlink-radio',
      label: 'Radio',
      kind: 'dynamic',
      isAvailable: ({ config }) => config.parser.id === 'mavlink' && config.transport.kind !== 'file',
      preload: preloadHammerRadioPanel,
      Component: HammerRadioSessionPanel,
    },
    {
      id: 'mavlink-tuning',
      label: 'Tuning',
      kind: 'dynamic',
      isAvailable: ({ config }) => config.parser.id === 'mavlink' && config.transport.kind !== 'file',
      preload: preloadHammerTuningPanel,
      Component: HammerTuningSessionPanel,
    },
    {
      id: 'mavlink-sdlogs',
      label: 'Vehicle Logs',
      kind: 'dynamic',
      isAvailable: ({ config }) => config.parser.id === 'mavlink',
      preload: preloadMavlinkLogBrowserPanel,
      Component: MavlinkLogBrowserSessionPanel,
    },
    {
      id: 'mavlink-shell',
      label: 'Shell',
      kind: 'dynamic',
      isAvailable: ({ config }) => config.parser.id === 'mavlink' && config.transport.kind !== 'file',
      preload: preloadPx4ShellPanel,
      Component: Px4ShellSessionPanel,
    },
  ];

export const BASE_SESSION_PANEL_DESCRIPTORS: readonly SessionPanelDescriptor[] =
  BASE_SESSION_PANELS;

export const SESSION_PANEL_REGISTRY: Readonly<Record<SessionPanelTabId, SessionPanelDescriptor>> =
  Object.fromEntries(
    [...BASE_SESSION_PANELS, ...DYNAMIC_SESSION_PANELS].map((panel) => [panel.id, panel]),
  ) as Record<SessionPanelTabId, SessionPanelDescriptor>;

export function getAvailableBaseSessionPanels(
  context: SessionPanelAvailabilityContext,
): SessionPanelDescriptor[] {
  return BASE_SESSION_PANELS.filter((panel) => panel.isAvailable(context));
}

export function getSessionPanelDescriptor(
  panelId: SessionPanelTabId,
): SessionPanelDescriptor {
  return SESSION_PANEL_REGISTRY[panelId];
}

export function getProtocolPanelDescriptor(
  panelId: string,
): ProtocolPanelDescriptor | null {
  return PROTOCOL_PANEL_REGISTRY[panelId] ?? null;
}

export function preloadSessionPanel(panelId: SessionPanelTabId): void {
  SESSION_PANEL_REGISTRY[panelId].preload();
}

export function preloadSessionPanels(): void {
  for (const panel of BASE_SESSION_PANELS) {
    panel.preload();
  }
}

export function scheduleSessionPanelPreload(
  callback: () => void = preloadSessionPanels,
): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(callback, {
      timeout: PANEL_PRELOAD_TIMEOUT_MS,
    });
    return () => window.cancelIdleCallback(handle);
  }

  const timeoutId = window.setTimeout(callback, PANEL_PRELOAD_FALLBACK_DELAY_MS);
  return () => window.clearTimeout(timeoutId);
}
