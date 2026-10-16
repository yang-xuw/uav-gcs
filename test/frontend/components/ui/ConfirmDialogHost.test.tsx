import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  requestConfirmation,
  useConfirmDialogStore,
} from '@src/store/useConfirmDialogStore';
import ConfirmDialogHost from '@src/components/ui/ConfirmDialogHost';

describe('ConfirmDialogHost', () => {
  it('resolves queued confirmations in order', async () => {
    render(<ConfirmDialogHost />);
    const first = requestConfirmation({ title: 'First action', message: 'First message' });
    const second = requestConfirmation({ title: 'Second action', message: 'Second message' });

    expect(await screen.findByText('First action')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await expect(first).resolves.toBe(true);

    expect(await screen.findByText('Second action')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await expect(second).resolves.toBe(false);
    await waitFor(() => expect(useConfirmDialogStore.getState().current).toBeNull());
  });
});
