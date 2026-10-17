import ResizableSidebar from '@src/components/ui/ResizableSidebar';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

function setupPointerCapture(element: HTMLElement) {
  const captured = new Set<number>();
  element.setPointerCapture = id => { captured.add(id); };
  element.hasPointerCapture = id => captured.has(id);
  element.releasePointerCapture = id => { captured.delete(id); };
}

describe('resource sidebar resizing', () => {
  it('resizes during dragging and commits the width once on release', () => {
    const commit = vi.fn();
    function Sidebar() {
      const [width, setWidth] = useState(256);
      return <ResizableSidebar width={width} onWidthChange={next => { setWidth(next); commit(next); }}>Resources</ResizableSidebar>;
    }
    const { unmount } = render(<Sidebar />);
    const separator = screen.getByRole('separator');
    setupPointerCapture(separator);
    fireEvent.pointerDown(separator, { button: 0, pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 360 });
    expect(separator.getAttribute('aria-valuenow')).toBe('316');
    expect(commit).not.toHaveBeenCalled();
    fireEvent.pointerUp(separator, { pointerId: 1 });
    expect(commit).toHaveBeenCalledExactlyOnceWith(316);
    expect(document.body.style.cursor).toBe('');
    fireEvent.pointerDown(separator, { button: 0, pointerId: 2, clientX: 360 });
    unmount();
    expect(document.body.style.userSelect).toBe('');
  });

  it('discards a cancelled drag and supports keyboard resizing and reset', () => {
    const commit = vi.fn();
    render(<ResizableSidebar width={256} onWidthChange={commit}>Resources</ResizableSidebar>);
    const separator = screen.getByRole('separator');
    setupPointerCapture(separator);
    fireEvent.pointerDown(separator, { button: 0, pointerId: 1, clientX: 300 });
    fireEvent.pointerMove(separator, { pointerId: 1, clientX: 10 });
    expect(separator.getAttribute('aria-valuenow')).toBe('200');
    fireEvent.pointerCancel(separator, { pointerId: 1 });
    expect(separator.getAttribute('aria-valuenow')).toBe('256');
    expect(commit).not.toHaveBeenCalled();
    fireEvent.keyDown(separator, { key: 'ArrowRight', shiftKey: true });
    expect(commit).toHaveBeenLastCalledWith(288);
    fireEvent.keyDown(separator, { key: 'Home' });
    expect(commit).toHaveBeenLastCalledWith(200);
    fireEvent.doubleClick(separator);
    expect(commit).toHaveBeenLastCalledWith(256);
  });

  it('constrains the displayed width on smaller windows without overwriting the saved preference', () => {
    const commit = vi.fn();
    const original = window.innerWidth;
    render(<ResizableSidebar width={480} onWidthChange={commit}>Resources</ResizableSidebar>);
    act(() => { window.innerWidth = 800; window.dispatchEvent(new Event('resize')); });
    expect(screen.getByRole('separator').getAttribute('aria-valuenow')).toBe('320');
    expect(commit).not.toHaveBeenCalled();
    act(() => { window.innerWidth = original; window.dispatchEvent(new Event('resize')); });
  });
});
