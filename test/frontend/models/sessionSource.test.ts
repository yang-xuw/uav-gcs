import type { ParserCapabilities, SessionConfig } from '@src/models/session';
import {
  canQueryIndexedPlot,
  documentExtensions,
  parserForDocument,
  sessionSourceKind,
} from '@src/models/sessionSource';
import { describe, expect, it } from 'vitest';

const capabilities: ParserCapabilities = {
  decodedView: true,
  numericChannels: true,
  protocolPanel: null,
  txTemplates: false,
  indexedPlot: true,
  messageHistory: true,
};
const file = (path: string): SessionConfig => ({ id: 's', name: 's', parser: { id: 'hlog' }, transport: { kind: 'file', path, readOnly: true } });

describe('session source capabilities', () => {
  it('discovers a new file parser through metadata without another frontend format list', () => {
    const parsers = [{
      id: 'new-parser',
      displayName: 'New log',
      sourceKind: 'file' as const,
      fileExtensions: ['flightlog'],
      capabilities,
    }];
    expect(parserForDocument('/flight.partial.FLIGHTLOG', parsers)?.id).toBe('new-parser');
    expect(documentExtensions(parsers)).toEqual(['ugs', 'flightlog']);
    expect(parserForDocument('/flight.txt', parsers)).toBeUndefined();
  });
  it('does not issue backend queries for an HLOG restored from a UGS archive', () => {
    expect(sessionSourceKind(file('/logs/test.ugs'))).toBe('archive');
    expect(canQueryIndexedPlot(file('/logs/test.ugs'), 'ready', capabilities)).toBe(false);
    expect(canQueryIndexedPlot(file('/logs/test.hlog'), 'ready', capabilities)).toBe(true);
    expect(canQueryIndexedPlot(file('/logs/test.hlog'), 'loading', capabilities)).toBe(false);
  });
});
