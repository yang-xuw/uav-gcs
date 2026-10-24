import { lazy } from 'react';
import {
  loadDecodedMessagesPanel,
  loadIoPanel,
  loadMavlinkFlightPanel,
  loadMavlinkLogBrowserPanel,
  loadMavlinkParameterPanel,
  loadMavlinkActuatorPanel,
  loadMavlinkRadioPanel,
  loadMavlinkTuningPanel,
  loadMavlinkShellPanel,
  loadPlotPanel,
  loadProtocolPanelHost,
  loadSessionLogPanel,
  loadTerminalPanel,
} from './sessionPanelModules';
import type { SessionPanelRenderProps } from './sessionPanelRegistry';

const IoPanel = lazy(loadIoPanel);
const TerminalPanel = lazy(loadTerminalPanel);
const SessionLogPanel = lazy(loadSessionLogPanel);
const DecodedMessagesPanel = lazy(loadDecodedMessagesPanel);
const PlotPanel = lazy(loadPlotPanel);
const ProtocolPanelHost = lazy(loadProtocolPanelHost);
const MavlinkParameterPanel = lazy(loadMavlinkParameterPanel);
const MavlinkTuningPanel = lazy(loadMavlinkTuningPanel);
const MavlinkRadioPanel = lazy(loadMavlinkRadioPanel);
const MavlinkActuatorPanel = lazy(loadMavlinkActuatorPanel);
const MavlinkShellPanel = lazy(loadMavlinkShellPanel);
const MavlinkLogBrowserPanel = lazy(loadMavlinkLogBrowserPanel);
const MavlinkFlightPanel = lazy(loadMavlinkFlightPanel);

export function IoSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <IoPanel sessionId={sessionId} />;
}

export function TerminalSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <TerminalPanel sessionId={sessionId} />;
}

export function EventSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <SessionLogPanel sessionId={sessionId} />;
}

export function DecodedSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <DecodedMessagesPanel sessionId={sessionId} />;
}

export function PlotSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <PlotPanel sessionId={sessionId} />;
}

export function ProtocolSessionPanel({
  sessionId,
  onOpenPanel,
}: SessionPanelRenderProps) {
  return <ProtocolPanelHost sessionId={sessionId} onOpenPanel={onOpenPanel} />;
}

export function MavlinkParameterSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <MavlinkParameterPanel sessionId={sessionId} />;
}

export function MavlinkTuningSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <MavlinkTuningPanel sessionId={sessionId} />;
}

export function MavlinkRadioSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <MavlinkRadioPanel sessionId={sessionId} />;
}

export function MavlinkActuatorSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <MavlinkActuatorPanel sessionId={sessionId} />;
}

export function MavlinkShellSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <MavlinkShellPanel sessionId={sessionId} />;
}

export function MavlinkLogBrowserSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <MavlinkLogBrowserPanel sessionId={sessionId} />;
}

export function MavlinkFlightProtocolPanel({
  sessionId,
  onOpenPanel,
}: SessionPanelRenderProps) {
  return <MavlinkFlightPanel sessionId={sessionId} onOpenPanel={onOpenPanel} />;
}
