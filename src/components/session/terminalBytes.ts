import type { RawFrameEvent } from '../../services/SessionBridge';

export function decodeTerminalFrameBytes(frame: RawFrameEvent): Uint8Array {
  const tokens = frame.hexPreview.trim().split(/\s+/);
  if (tokens.length === 1 && tokens[0] === '') return new Uint8Array();

  const bytes = new Uint8Array(tokens.length);
  let length = 0;
  for (const token of tokens) {
    if (!/^[0-9a-fA-F]{2}$/.test(token)) continue;
    bytes[length] = Number.parseInt(token, 16);
    length += 1;
  }
  return length === bytes.length ? bytes : bytes.slice(0, length);
}
