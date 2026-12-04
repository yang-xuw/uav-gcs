import { lazy } from 'react';
import {
  loadDecodedMessagesPanel,
  loadIoPanel,
  loadMavlinkFlightPanel,
  loadMavlinkLogBrowserPanel,
  loadMavlinkParameterPanel,
  loadLogParameterPanel,
  loadHammerActuatorPanel,
  loadHammerRadioPanel,
  loadHammerTuningPanel,
  loadPx4ShellPanel,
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
const LogParameterPanel = lazy(loadLogParameterPanel);
const HammerTuningPanel = lazy(loadHammerTuningPanel);
const HammerRadioPanel = lazy(loadHammerRadioPanel);
const HammerActuatorPanel = lazy(loadHammerActuatorPanel);
const Px4ShellPanel = lazy(loadPx4ShellPanel);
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

export function LogParameterSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <LogParameterPanel sessionId={sessionId} />;
}

export function HammerTuningSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <HammerTuningPanel sessionId={sessionId} />;
}

export function HammerRadioSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <HammerRadioPanel sessionId={sessionId} />;
}

export function HammerActuatorSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <HammerActuatorPanel sessionId={sessionId} />;
}

export function Px4ShellSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <Px4ShellPanel sessionId={sessionId} />;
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
