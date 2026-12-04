import {
  BASE_SESSION_PANEL_DESCRIPTORS,
  getAvailableBaseSessionPanels,
  getSessionPanelDescriptor,
  SESSION_PANEL_REGISTRY,
} from '@src/components/session/workspace/sessionPanelRegistry';
import { resolveActiveSessionPanel } from '@src/components/session/workspace/useSessionPanelNavigation';
import type { ParserCapabilities, SessionConfig } from '@src/models/session';
import { describe, expect, it } from 'vitest';

const noCapabilities: ParserCapabilities = {
  decodedView: false,
  numericChannels: false,
  protocolPanel: null,
  txTemplates: false,
  messageHistory: false,
};

const fullCapabilities: ParserCapabilities = {
  decodedView: true,
  numericChannels: true,
  protocolPanel: 'mavlink-flight',
  txTemplates: true,
  messageHistory: false,
};

function sessionConfig(overrides: Partial<SessionConfig> = {}): SessionConfig {
  return {
    id: 'test-session',
    name: 'Test Session',
    transport: { kind: 'tcp-client', host: '127.0.0.1', port: 14550 },
    parser: { id: 'raw' },
    ...overrides,
  };
}

describe('session panel registry', () => {
  it('registers every panel id exactly once', () => {
    expect(Object.keys(SESSION_PANEL_REGISTRY).sort()).toEqual([
      'decoded',
      'io',
      'log-params',
      'logs',
      'mavlink-actuator',
      'mavlink-params',
      'mavlink-radio',
      'mavlink-sdlogs',
      'mavlink-shell',
      'mavlink-tuning',
      'plot',
      'protocol',
      'terminal',
    ]);
  });

  it('shows only the terminal panel for terminal sessions', () => {
    const panels = getAvailableBaseSessionPanels({
      config: sessionConfig({ parser: { id: 'terminal' } }),
      capabilities: noCapabilities,
    });

    expect(panels.map((panel) => panel.id)).toEqual(['terminal']);
  });

  it('keeps the basic console and events available for raw live sessions', () => {
    const panels = getAvailableBaseSessionPanels({
      config: sessionConfig(),
      capabilities: noCapabilities,
    });

    expect(panels.map((panel) => panel.id)).toEqual(['io', 'logs']);
  });

  it('exposes all base panels for a fully capable live parser', () => {
    const panels = getAvailableBaseSessionPanels({
      config: sessionConfig({ parser: { id: 'mavlink' } }),
      capabilities: fullCapabilities,
    });

    expect(panels.map((panel) => panel.id)).toEqual([
      'protocol',
      'decoded',
      'plot',
      'io',
      'logs',
    ]);
  });

  it('hides Console for parser files but retains it for UGS archives', () => {
    const hlogPanels = getAvailableBaseSessionPanels({
      config: sessionConfig({
        transport: { kind: 'file', path: '/tmp/flight.hlog', readOnly: true },
        parser: { id: 'hlog' },
      }),
      capabilities: fullCapabilities,
    });
    const archivePanels = getAvailableBaseSessionPanels({
      config: sessionConfig({
        transport: { kind: 'file', path: '/tmp/flight.ugs', readOnly: true },
      }),
      capabilities: noCapabilities,
    });

    expect(hlogPanels.some((panel) => panel.id === 'io')).toBe(false);
    expect(archivePanels.some((panel) => panel.id === 'io')).toBe(true);
  });

  it('offers a read-only Parameters tab for HLG files and their archives', () => {
    for (const path of ['/flight.hlg', '/flight.ugs']) {
      const panels = getAvailableBaseSessionPanels({ config: sessionConfig({ parser: { id: 'hlg' },
        transport: { kind: 'file', path, readOnly: true } }), capabilities: fullCapabilities });
      expect(panels.some(panel => panel.id === 'log-params')).toBe(true);
      expect(panels.find(panel => panel.id === 'log-params')?.label).toBe('Parameters');
    }
  });

  it('limits dynamic MAVLink tools to MAVLink sessions', () => {
    const descriptor = getSessionPanelDescriptor('mavlink-params');

    expect(descriptor.kind).toBe('dynamic');
    expect(descriptor.isAvailable({
      config: sessionConfig({ parser: { id: 'mavlink' } }),
      capabilities: fullCapabilities,
    })).toBe(true);
    expect(descriptor.isAvailable({
      config: sessionConfig(),
      capabilities: noCapabilities,
    })).toBe(false);
  });

  it('keeps Parameters and Actuator as separate tools', () => {
    const parameters = getSessionPanelDescriptor('mavlink-params');
    const actuator = getSessionPanelDescriptor('mavlink-actuator');
    expect(parameters.label).toBe('Parameters');
    expect(actuator.label).toBe('Actuator');
    expect(parameters.Component).not.toBe(actuator.Component);
    expect(actuator.isAvailable({ config: sessionConfig({ parser: { id: 'mavlink' } }), capabilities: fullCapabilities })).toBe(true);
    expect(actuator.isAvailable({ config: sessionConfig({ parser: { id: 'mavlink' }, transport: { kind: 'file', path: 'flight.ulg', readOnly: true } }), capabilities: fullCapabilities })).toBe(false);
  });

  it('opens Tuning independently for live MAVLink devices', () => {
    const tuning = getSessionPanelDescriptor('mavlink-tuning');
    expect(tuning.label).toBe('Tuning');
    expect(tuning.isAvailable({ config: sessionConfig({ parser: { id: 'mavlink' } }), capabilities: fullCapabilities })).toBe(true);
    expect(tuning.isAvailable({ config: sessionConfig({ parser: { id: 'mavlink' }, transport: { kind: 'file', path: '/log.ugs', readOnly: true } }), capabilities: fullCapabilities })).toBe(false);
  });

  it('offers Shell only for live MAVLink connections', () => {
    const shell = getSessionPanelDescriptor('mavlink-shell');
    expect(shell.kind).toBe('dynamic');
    expect(shell.isAvailable({ config: sessionConfig({ parser: { id: 'mavlink' } }), capabilities: fullCapabilities })).toBe(true);
    expect(shell.isAvailable({ config: sessionConfig(), capabilities: noCapabilities })).toBe(false);
    expect(shell.isAvailable({
      config: sessionConfig({ parser: { id: 'mavlink' }, transport: { kind: 'file', path: '/log.ugs', readOnly: true } }),
      capabilities: fullCapabilities,
    })).toBe(false);
  });

  it('opens Radio independently for live MAVLink devices', () => {
    const radio = getSessionPanelDescriptor('mavlink-radio');
    expect(radio.label).toBe('Radio');
    expect(radio.Component).not.toBe(getSessionPanelDescriptor('mavlink-params').Component);
    expect(radio.isAvailable({ config: sessionConfig({ parser: { id: 'mavlink' } }), capabilities: fullCapabilities })).toBe(true);
    expect(radio.isAvailable({ config: sessionConfig(), capabilities: noCapabilities })).toBe(false);
    expect(radio.isAvailable({ config: sessionConfig({ parser: { id: 'mavlink' }, transport: { kind: 'file', path: '/log.ugs', readOnly: true } }), capabilities: fullCapabilities })).toBe(false);
  });
});

describe('active session panel resolution', () => {
  it('keeps an available requested panel', () => {
    expect(resolveActiveSessionPanel(
      'io',
      BASE_SESSION_PANEL_DESCRIPTORS,
      [],
    )).toBe('io');
  });

  it('falls back to the first available base panel', () => {
    const basePanels = BASE_SESSION_PANEL_DESCRIPTORS.filter(
      (panel) => panel.id === 'plot' || panel.id === 'logs',
    );

    expect(resolveActiveSessionPanel('mavlink-params', basePanels, [])).toBe('plot');
  });

  it('keeps an open dynamic panel active', () => {
    expect(resolveActiveSessionPanel(
      'mavlink-sdlogs',
      BASE_SESSION_PANEL_DESCRIPTORS,
      ['mavlink-sdlogs'],
    )).toBe('mavlink-sdlogs');
  });
});
