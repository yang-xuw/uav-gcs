import App from '@src/App';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

const { settingsLoaded, settingsReady, releaseSettings } = vi.hoisted(() => {
  let releaseSettings!: () => void;
  const settingsReady = new Promise<void>(resolve => { releaseSettings = resolve; });
  return { settingsLoaded: vi.fn(), settingsReady, releaseSettings };
});

vi.mock('@src/services/SessionBridge', async importOriginal => ({
  ...await importOriginal<typeof import('@src/services/SessionBridge')>(),
  listParsers: () => new Promise(() => {}),
  clearSessionRecoveries: () => new Promise(() => {}),
  onSessionEvent: async () => () => {},
  getAppRuntimeInfo: async () => ({ packageVersion: '1.0.0', platform: 'windows', architecture: 'x86_64', appDataDir: '', documentsDir: '' }),
}));
vi.mock('@src/components/SettingsDialog', async importOriginal => {
  settingsLoaded();
  await settingsReady;
  return importOriginal();
});

it('shows the workspace while startup IPC is pending and keeps a delayed dialog cancellable', async () => {
  render(<App />);
  expect(screen.getByTitle('New connection')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Logs' })).toBeTruthy();
  expect(settingsLoaded).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(screen.getByRole('dialog', { name: 'Settings' }).textContent).toContain('Loading');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => releaseSettings());
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(await screen.findByText('Appearance')).toBeTruthy();
  expect(settingsLoaded).toHaveBeenCalledOnce();
});
