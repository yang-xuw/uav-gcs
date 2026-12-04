import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToolView } from '../components/ToolsWorkspace';
import type { WorkspaceSection } from '../components/WorkspaceSidebar';
import type { SessionConfig } from '../models/session';
import { useAppPreferencesStore } from '../store/useAppPreferencesStore';
import { useSessionStore } from '../store/useSessionStore';

interface WorkspaceLocation {
  section: WorkspaceSection;
  activeTool: ToolView;
}

const STORAGE_KEY = 'uav-gcs-last-workspace';

function loadLocation(): WorkspaceLocation {
  const fallback: WorkspaceLocation = { section: 'live', activeTool: 'overview' };
  if (!useAppPreferencesStore.getState().preferences.restoreWorkspace) return fallback;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<WorkspaceLocation> | null;
    return {
      section: parsed?.section === 'logs' || parsed?.section === 'tools' ? parsed.section : 'live',
      activeTool: parsed?.activeTool === 'firmware' || parsed?.activeTool === 'cdc-firmware'
        || parsed?.activeTool === 'diagnostics' || parsed?.activeTool === 'lan-transfer' ? parsed.activeTool : 'overview',
    };
  } catch {
    return fallback;
  }
}

function resourceSection(config: SessionConfig): 'live' | 'logs' {
  return config.transport.kind === 'file' ? 'logs' : 'live';
}

/** Remember each resource workspace independently; panel selection remains session-scoped. */
export function useWorkspaceNavigation() {
  const [location, setLocation] = useState(loadLocation);
  const lastSession = useRef<Partial<Record<'live' | 'logs', string>>>({});
  const activeConfig = useSessionStore(state => state.sessionsById[state.activeSessionId ?? '']);

  useEffect(() => {
    const remember = () => {
      const state = useSessionStore.getState();
      const config = state.sessionsById[state.activeSessionId ?? ''];
      if (config) lastSession.current[resourceSection(config)] = config.id;
    };
    remember();
    return useSessionStore.subscribe((state, previous) => {
      if (state.activeSessionId !== previous.activeSessionId || state.sessionsById !== previous.sessionsById) remember();
    });
  }, []);

  const section: WorkspaceSection = location.section === 'tools'
    ? 'tools' : activeConfig ? resourceSection(activeConfig) : location.section;

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ section, activeTool: location.activeTool }));
  }, [section, location.activeTool]);

  const selectSection = useCallback((next: WorkspaceSection) => {
    setLocation(current => ({ ...current, section: next }));
    if (next === 'tools') return;

    const state = useSessionStore.getState();
    const matches = (id: string | undefined): id is string => Boolean(id && state.sessionsById[id] && resourceSection(state.sessionsById[id]) === next);
    const remembered = lastSession.current[next];
    const selected = matches(remembered) ? remembered : state.sessionOrder.find(matches) ?? null;
    state.setActiveSession(selected);
  }, []);

  const selectTool = useCallback((activeTool: ToolView) => {
    setLocation({ section: 'tools', activeTool });
  }, []);

  return { section, activeTool: location.activeTool, selectSection, selectTool };
}
