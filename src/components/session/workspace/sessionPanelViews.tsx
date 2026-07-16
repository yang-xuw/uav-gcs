import { lazy } from 'react';
import type { SessionPanelRenderProps } from './sessionPanelRegistry';
import {
  loadDecodedMessagesPanel,
  loadIoPanel,
  loadMavlinkFlightPanel,
  loadMavlinkLogBrowserPanel,
  loadMavlinkParameterPanel,
  loadPlotPanel,
  loadProtocolPanelHost,
  loadSessionLogPanel,
} from './sessionPanelModules';

const IoPanel = lazy(loadIoPanel);
const SessionLogPanel = lazy(loadSessionLogPanel);
const DecodedMessagesPanel = lazy(loadDecodedMessagesPanel);
const PlotPanel = lazy(loadPlotPanel);
const ProtocolPanelHost = lazy(loadProtocolPanelHost);
const MavlinkParameterPanel = lazy(loadMavlinkParameterPanel);
const MavlinkLogBrowserPanel = lazy(loadMavlinkLogBrowserPanel);
const MavlinkFlightPanel = lazy(loadMavlinkFlightPanel);

export function IoSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <IoPanel sessionId={sessionId} />;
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

export function MavlinkLogBrowserSessionPanel({ sessionId }: SessionPanelRenderProps) {
  return <MavlinkLogBrowserPanel sessionId={sessionId} />;
}

export function MavlinkFlightProtocolPanel({
  sessionId,
  onOpenPanel,
}: SessionPanelRenderProps) {
  return <MavlinkFlightPanel sessionId={sessionId} onOpenPanel={onOpenPanel} />;
}

