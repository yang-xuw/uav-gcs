import FlightHud from '@src/components/session/mavlink/common/flight/FlightHud';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('attitude instrument', () => {
  it('requires both attitude axes and keeps missing telemetry distinct from a level aircraft', () => {
    const { rerender } = render(<FlightHud roll={0} pitch={null} heading={0} />);
    expect(screen.getByRole('img', { name: 'Attitude unavailable' })).toBeTruthy();
    expect(screen.getByText('No attitude data')).toBeTruthy();
    expect(screen.getByLabelText('Heading 000.00°')).toBeTruthy();
    rerender(<FlightHud roll={0} pitch={0} heading={null} />);
    expect(screen.queryByText('No attitude data')).toBeNull();
    expect(screen.getByRole('img', { name: 'Attitude: roll 0.0°, pitch 0.0°, heading —' })).toBeTruthy();
  });

  it('moves the horizon down for positive pitch along the rolled axis and wraps heading at north', () => {
    const { container, rerender } = render(<FlightHud roll={30} pitch={10} heading={359.999} />);
    expect(screen.getByLabelText('Heading 000.00°')).toBeTruthy();
    const pitch = container.querySelector('g[transform="translate(0 32)"]');
    expect(pitch?.parentElement?.getAttribute('transform')).toBe('rotate(-30)');
    rerender(<FlightHud roll={-30} pitch={-10} heading={-1.2345} />);
    expect(screen.getByLabelText('Heading 358.77°')).toBeTruthy();
    expect(container.querySelector('g[transform="translate(0 -32)"]')?.parentElement?.getAttribute('transform')).toBe('rotate(30)');
  });

  it('marks the last received attitude as stale while offline', () => {
    const { container, rerender } = render(<FlightHud roll={5} pitch={2} heading={90} stale />);
    expect(screen.getByText('· Last known')).toBeTruthy();
    expect(container.querySelector('section')?.dataset.stale).toBe('true');

    rerender(<FlightHud roll={null} pitch={null} heading={null} stale />);
    expect(screen.queryByText('· Last known')).toBeNull();
    expect(container.querySelector('section')?.dataset.stale).toBe('false');
  });
});
