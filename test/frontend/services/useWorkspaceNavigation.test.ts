import { DEFAULT_APP_PREFERENCES } from '@src/services/appPreferences';
import { useWorkspaceNavigation } from '@src/services/useWorkspaceNavigation';
import { useAppPreferencesStore } from '@src/store/useAppPreferencesStore';
import { useSessionStore } from '@src/store/useSessionStore';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

beforeEach(() => {
  window.localStorage.clear();
  useAppPreferencesStore.setState({ preferences: { ...DEFAULT_APP_PREFERENCES } });
  useSessionStore.setState(useSessionStore.getInitialState(), true);
  const store = useSessionStore.getState();
  for (const id of ['live-a', 'live-b']) store.addSession({
    id, name: id, parser: { id: 'mavlink' }, transport: { kind: 'tcp-client', host: 'localhost', port: 8080 },
  });
  for (const id of ['file-a', 'file-b']) store.addSession({
    id, name: id, parser: { id: 'ulg' }, transport: { kind: 'file', path: `/${id}.ulg`, readOnly: true },
  });
});

describe('workspace navigation memory', () => {
  it('restores the CDC firmware tool after restarting the UI', () => {
    useAppPreferencesStore.setState({ preferences: { ...DEFAULT_APP_PREFERENCES, restoreWorkspace: true } });
    window.localStorage.setItem('uav-gcs-last-workspace', JSON.stringify({ section: 'tools', activeTool: 'cdc-firmware' }));
    const { result } = renderHook(useWorkspaceNavigation);
    expect(result.current.section).toBe('tools');
    expect(result.current.activeTool).toBe('cdc-firmware');
  });
  it('returns to the last live connection and file, including their selected panels', () => {
    const { result } = renderHook(useWorkspaceNavigation);
    act(() => {
      useSessionStore.getState().setActiveSession('live-b');
      useSessionStore.getState().setSessionActivePanel('live-b', 'plot');
      result.current.selectSection('logs');
      useSessionStore.getState().setActiveSession('file-b');
      useSessionStore.getState().setSessionActivePanel('file-b', 'decoded');
    });
    act(() => result.current.selectSection('live'));
    expect(result.current.section).toBe('live');
    expect(useSessionStore.getState().activeSessionId).toBe('live-b');
    expect(useSessionStore.getState().activePanelBySession['live-b']).toBe('plot');
    act(() => result.current.selectSection('logs'));
    expect(result.current.section).toBe('logs');
    expect(useSessionStore.getState().activeSessionId).toBe('file-b');
    expect(useSessionStore.getState().activePanelBySession['file-b']).toBe('decoded');
  });

  it('keeps the chosen tool when leaving and returning to Tools', () => {
    const { result } = renderHook(useWorkspaceNavigation);
    act(() => result.current.selectTool('diagnostics'));
    act(() => result.current.selectSection('live'));
    act(() => result.current.selectSection('tools'));
    expect(result.current.section).toBe('tools');
    expect(result.current.activeTool).toBe('diagnostics');
    act(() => result.current.selectTool('firmware'));
    act(() => result.current.selectSection('logs'));
    act(() => result.current.selectSection('tools'));
    expect(result.current.activeTool).toBe('firmware');
  });

  it('falls back to an existing resource when the remembered one has been closed', () => {
    const { result } = renderHook(useWorkspaceNavigation);
    act(() => useSessionStore.getState().setActiveSession('live-b'));
    act(() => result.current.selectSection('logs'));
    act(() => useSessionStore.getState().removeSessionDef('live-b'));
    act(() => result.current.selectSection('live'));
    expect(useSessionStore.getState().activeSessionId).toBe('live-a');
    act(() => useSessionStore.getState().removeSessionDef('live-a'));
    act(() => result.current.selectSection('tools'));
    act(() => result.current.selectSection('live'));
    expect(useSessionStore.getState().activeSessionId).toBeNull();
    expect(result.current.section).toBe('live');
  });
});
