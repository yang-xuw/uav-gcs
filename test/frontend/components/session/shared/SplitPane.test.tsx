import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SplitPane from '@src/components/session/shared/SplitPane';

describe('SplitPane', () => {
  it('supports keyboard resizing and clamps at the configured limits', () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <SplitPane
        start={<div>Start</div>}
        end={<div>End</div>}
        value={55}
        onValueChange={onValueChange}
        separatorLabel="Resize test columns"
      />,
    );

    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowRight' });
    expect(onValueChange).toHaveBeenLastCalledWith(57);

    rerender(
      <SplitPane
        start={<div>Start</div>}
        end={<div>End</div>}
        value={70}
        onValueChange={onValueChange}
        separatorLabel="Resize test columns"
      />,
    );
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowRight' });
    expect(onValueChange).toHaveBeenLastCalledWith(70);
  });

  it('restores the configured split on double click', () => {
    const onValueChange = vi.fn();
    render(
      <SplitPane
        start={<div>Start</div>}
        end={<div>End</div>}
        value={62}
        resetValue={55}
        onValueChange={onValueChange}
        separatorLabel="Resize test columns"
      />,
    );

    fireEvent.doubleClick(screen.getByRole('separator'));
    expect(onValueChange).toHaveBeenCalledWith(55);
  });
});

