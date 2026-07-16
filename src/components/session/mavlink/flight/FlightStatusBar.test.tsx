import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { MavlinkFlightState } from '../useMavlinkSelectors';
import FlightStatusBar, { type FlightDetailId } from './FlightStatusBar';
import FlightStatusDetails from './FlightStatusDetails';

const flight: MavlinkFlightState = {
  roll: 2.5,
  pitch: -1.2,
  yaw: 45,
  absoluteAltitude: 528.3,
  aboveGroundAltitude: 38.4,
  relativeAltitude: 40.1,
  batteryPercent: 72,
  batteryVoltage: 16.4,
  batteryCurrent: 3.2,
  gpsSatellites: 17,
  gpsFixType: 3,
  armed: false,
  flightMode: '4',
  heartbeatLastSeenMs: 1_000,
  groundSpeed: 12.3,
  airSpeed: 14.6,
  climbRate: 0.8,
  heading: 45,
  throttlePercent: 48,
  lat: 30.6586,
  lon: 104.0648,
};

function StatusHarness() {
  const [selected, setSelected] = useState<FlightDetailId | null>(null);
  return (
    <>
      <FlightStatusBar
        flight={flight}
        isLive
        selectedDetail={selected}
        onSelectDetail={setSelected}
      />
      {selected && (
        <FlightStatusDetails
          detail={selected}
          flight={flight}
          isLive
          onClose={() => setSelected(null)}
        />
      )}
    </>
  );
}

describe('FlightStatusBar', () => {
  it('opens detailed telemetry for each clickable status', () => {
    render(<StatusHarness />);

    const altitudeButton = screen.getByRole('button', { name: /Altitude/ });
    expect(altitudeButton.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(altitudeButton);

    expect(altitudeButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Altitude detail')).toBeTruthy();
    expect(screen.getByText('Above ground (AGL)')).toBeTruthy();
    expect(screen.getByText('38.4 m')).toBeTruthy();

    fireEvent.click(altitudeButton);
    expect(screen.queryByText('Altitude detail')).toBeNull();
  });
});
