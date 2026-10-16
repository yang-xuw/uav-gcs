import { describe, expect, it } from 'vitest';
import type { RawFrameEvent } from '@src/models/session';
import { decodeTerminalFrameBytes } from '@src/components/session/terminalBytes';

function frame(hexPreview: string): RawFrameEvent {
  return {
    sessionId: 'terminal-session',
    frameId: '1',
    timestampMs: 1,
    direction: 'rx',
    sizeBytes: 0,
    textPreview: null,
    hexPreview,
    truncated: false,
  };
}

describe('terminal byte decoding', () => {
  it('preserves raw bytes instead of round-tripping through text', () => {
    expect([...decodeTerminalFrameBytes(frame('1b 5b 33 31 6d ff 00'))]).toEqual([
      0x1b,
      0x5b,
      0x33,
      0x31,
      0x6d,
      0xff,
      0x00,
    ]);
  });

  it('ignores malformed preview tokens safely', () => {
    expect([...decodeTerminalFrameBytes(frame('41 zz 42'))]).toEqual([0x41, 0x42]);
    expect([...decodeTerminalFrameBytes(frame(''))]).toEqual([]);
  });
});
