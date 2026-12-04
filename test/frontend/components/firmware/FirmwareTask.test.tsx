import { FirmwareProgress } from '@src/components/firmware/FirmwareTask';
import { cdcStageView } from '@src/components/firmware/firmwareStages';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function progress(stage: string, percent: number, running = true) {
  return <FirmwareProgress stage={stage} view={cdcStageView(stage)} percent={percent} message="status" running={running} />;
}

it('explains a transfer that stops advancing and clears the hint when bytes move again', () => {
  const view = render(progress('transferring', 40));
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');
  act(() => { vi.advanceTimersByTime(2600); });
  expect(screen.getByText(/No acknowledgement for 2 s/)).toBeTruthy();

  view.rerender(progress('transferring', 41));
  expect(screen.queryByText(/No acknowledgement/)).toBeNull();
});

it('shows elapsed time instead of a percentage while the device works without byte progress', () => {
  render(progress('verifying', 100));
  act(() => { vi.advanceTimersByTime(3100); });
  expect(screen.getByText('Verifying and committing')).toBeTruthy();
  expect(screen.getByText('3 s')).toBeTruthy();
  expect(screen.queryByText('100%')).toBeNull();
});

it('does not tick or warn after the task has ended', () => {
  render(progress('error', 40, false));
  act(() => { vi.advanceTimersByTime(5000); });
  expect(screen.getByText('Failed')).toBeTruthy();
  expect(screen.getByText('40%')).toBeTruthy();
  expect(screen.queryByText(/No acknowledgement/)).toBeNull();
});
