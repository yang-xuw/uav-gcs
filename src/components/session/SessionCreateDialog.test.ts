import { describe, expect, it } from 'vitest';
import { validateNetworkPort } from '../../services/connectionValidation';

describe('connection endpoint validation', () => {
  it('accepts the complete user port range', () => {
    expect(validateNetworkPort('1', 'Port')).toBeNull();
    expect(validateNetworkPort('65535', 'Port')).toBeNull();
  });

  it('rejects empty, fractional, and out-of-range ports', () => {
    expect(validateNetworkPort('', 'TCP bind port')).toContain('1 to 65535');
    expect(validateNetworkPort('1.5', 'TCP bind port')).toContain('1 to 65535');
    expect(validateNetworkPort('0', 'TCP bind port')).toContain('1 to 65535');
    expect(validateNetworkPort('65536', 'TCP bind port')).toContain('1 to 65535');
  });
});
