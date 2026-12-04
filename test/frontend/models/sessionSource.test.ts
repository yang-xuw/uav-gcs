import type { ParserCapabilities, SessionConfig } from '@src/models/session';
import {
  documentExtensions,
  isDocumentPath,
  parserForDocument,
  sessionSourceKind,
} from '@src/models/sessionSource';
import { describe, expect, it } from 'vitest';

const capabilities: ParserCapabilities = {
  decodedView: true,
  numericChannels: true,
  protocolPanel: null,
  txTemplates: false,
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
    expect(isDocumentPath('/received/flight (2).flightlog', parsers)).toBe(true);
    expect(isDocumentPath('/received/session.UGS', parsers)).toBe(true);
    expect(isDocumentPath('/received/notes.txt', parsers)).toBe(false);
  });
  it('distinguishes an original log from its archived snapshot', () => {
    expect(sessionSourceKind(file('/logs/test.ugs'))).toBe('archive');
    expect(sessionSourceKind(file('/logs/test.hlog'))).toBe('log-file');
  });
});
