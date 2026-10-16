import FlightStatusBar, { type FlightDetailId } from '@src/components/session/mavlink/flight/FlightStatusBar';
import FlightStatusDetails from '@src/components/session/mavlink/flight/FlightStatusDetails';
import type { MavlinkFlightState } from '@src/components/session/mavlink/useMavlinkSelectors';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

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
  it('opens detailed telemetry without inserting it into the status grid', () => {
    render(<StatusHarness />);

    const batteryButton = screen.getByRole('button', { name: /Battery/ });
    expect(batteryButton.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(batteryButton);

    expect(batteryButton.getAttribute('aria-expanded')).toBe('true');
    const detail = screen.getByRole('dialog', { name: 'Battery detail' });
    expect(within(detail).getByText('Voltage')).toBeTruthy();
    expect(within(detail).getByText('16.4 V')).toBeTruthy();

    fireEvent.click(batteryButton);
    expect(screen.queryByRole('dialog', { name: 'Battery detail' })).toBeNull();
  });
});
