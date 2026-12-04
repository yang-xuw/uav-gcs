const textEncoder = new TextEncoder();
let lastRunId = 0;

export function nextRepeatRunId(): number {
  lastRunId = Math.max(lastRunId + 1, Date.now() * 1000);
  return lastRunId;
}

export function normalizeConsoleHex(payload: string): string {
  return payload.replace(/\s/g, '');
}

export function consolePayloadBytes(mode: 'text' | 'hex', payload: string, ending: 'none' | 'lf' | 'crlf'): number[] {
  const suffix = ending === 'lf' ? '\n' : ending === 'crlf' ? '\r\n' : '';
  if (mode === 'text') return Array.from(textEncoder.encode(payload + suffix));
  const hex = normalizeConsoleHex(payload);
  if (hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) throw new Error('Provide complete hexadecimal bytes.');
  const bytes: number[] = [];
  for (let index = 0; index < hex.length; index += 2) bytes.push(Number.parseInt(hex.slice(index, index + 2), 16));
  bytes.push(...textEncoder.encode(suffix));
  return bytes;
}
