import FlightStatusBar, { type FlightDetailId } from '@src/components/session/mavlink/common/flight/FlightStatusBar';
import FlightStatusDetails from '@src/components/session/mavlink/common/flight/FlightStatusDetails';
import type { MavlinkFlightState } from '@src/components/session/mavlink/common/useMavlinkSelectors';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

const flight: MavlinkFlightState = {
  roll: 2.5,
  pitch: -1.2,
  batteryPercent: 72,
  batteryVoltage: 16.4,
  batteryCurrent: 3.2,
  gpsSatellites: 17,
  gpsFixType: 3,
  armed: false,
  flightMode: '4',
  heartbeatLastSeenMs: 1_000,
  heading: 45,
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

  it('headlines the measured voltage when no charge percentage is reported', () => {
    render(<FlightStatusBar flight={{ ...flight, batteryPercent: null, batteryCurrent: null }} isLive
      selectedDetail={null} onSelectDetail={() => {}} />);

    const battery = screen.getByRole('button', { name: /Battery/ });
    expect(within(battery).getByText('16.4 V')).toBeTruthy();
    expect(within(battery).getByText('Charge level unavailable')).toBeTruthy();
  });

  it('marks last-known values as stale and drops their status colour when offline', () => {
    render(<FlightStatusBar flight={{ ...flight, armed: true }} isLive={false}
      selectedDetail={null} onSelectDetail={() => {}} />);

    const vehicle = screen.getByRole('button', { name: /Vehicle/ });
    expect(within(vehicle).getByText('· Last known')).toBeTruthy();
    expect(within(vehicle).getByText('Armed').className).not.toContain('text-amber-400');
  });

  it('does not mark placeholders as last known', () => {
    render(<FlightStatusBar flight={{ ...flight, armed: null }} isLive={false}
      selectedDetail={null} onSelectDetail={() => {}} />);

    const vehicle = screen.getByRole('button', { name: /Vehicle/ });
    expect(within(vehicle).getByText('Unknown')).toBeTruthy();
    expect(within(vehicle).queryByText('· Last known')).toBeNull();
  });
});
