import { useSessionStore } from '../../../../../store/useSessionStore';
import { useMavlinkFlightState } from '../useMavlinkSelectors';

export function useMavlinkFlightPanel(sessionId: string) {
  const status = useSessionStore(
    (state) => state.sessionStatusById[sessionId] ?? 'idle',
  );
  const flight = useMavlinkFlightState(sessionId);
  const position: [number, number] | null = flight.lat !== null && flight.lon !== null
    ? [flight.lat, flight.lon]
    : null;

  return {
    flight,
    position,
    isLive: status === 'connected' || status === 'ready',
  };
}
