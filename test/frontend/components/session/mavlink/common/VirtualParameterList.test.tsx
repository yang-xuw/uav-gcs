import VirtualParameterList from '@src/components/session/mavlink/common/VirtualParameterList';
import type { MavlinkParameterValue } from '@src/models/session';
import { mavlinkParamKey } from '@src/store/session/mavlinkStats';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const params: MavlinkParameterValue[] = Array.from({ length: 5000 }, (_, index) => ({
  sessionId: 's', name: `PARAM_${index}`, value: index, paramType: 'MAV_PARAM_TYPE_REAL32',
  paramIndex: index, paramCount: 5000, timestampMs: index, systemId: 1, componentId: 1,
}));
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() { } disconnect() { } }));

describe('parameter virtual list', () => {
  it('mounts only visible rows and reaches distant parameters by scrolling', () => {
    const { container, rerender } = render(<VirtualParameterList getKey={mavlinkParamKey} params={params} metadata={{}} editingKey={null} resetKey=""
      renderParameter={param => <div data-param>{param.name}</div>} />);
    expect(container.querySelectorAll('[data-param]').length).toBeLessThan(40);
    expect(screen.getByText('PARAM_0')).toBeTruthy();
    fireEvent.scroll(screen.getByTestId('parameter-scroll'), { target: { scrollTop: 40 * 4000 } });
    expect(screen.getByText('PARAM_4000')).toBeTruthy();
    expect(container.querySelectorAll('[data-param]').length).toBeLessThan(50);
    rerender(<VirtualParameterList getKey={mavlinkParamKey} params={[params[4]]} metadata={{}} editingKey={null} resetKey="PARAM_4"
      renderParameter={param => <div data-param>{param.name}</div>} />);
    expect(screen.getByText('PARAM_4')).toBeTruthy();
  });

  it('keeps the editor and its draft mounted outside the visible range', () => {
    function Editor() { const [value, setValue] = useState('draft'); return <input aria-label="draft" value={value} onChange={event => setValue(event.target.value)} />; }
    render(<VirtualParameterList getKey={mavlinkParamKey} params={params} metadata={{}} editingKey={mavlinkParamKey(params[0])} resetKey=""
      renderParameter={param => param === params[0] ? <Editor /> : <span>{param.name}</span>} />);
    const editor = screen.getByLabelText('draft');
    fireEvent.change(editor, { target: { value: 'unsaved' } });
    fireEvent.scroll(screen.getByTestId('parameter-scroll'), { target: { scrollTop: 50000 } });
    expect(screen.getByLabelText('draft')).toBe(editor);
    expect((editor as HTMLInputElement).value).toBe('unsaved');
  });
});
