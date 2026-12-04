import { VEHICLE_TOOLS } from '../../components/session/mavlink/vehicleTools';
import {
  getAvailableBaseSessionPanels, SESSION_PANEL_REGISTRY, type SessionPanelDescriptor,
} from '../../components/session/workspace/sessionPanelRegistry';
import { resolveActiveSessionPanel } from '../../components/session/workspace/useSessionPanelNavigation';
import type { SessionPanelTabId } from '../../models/sessionWorkspace';
import { useAppPreferencesStore } from '../../store/useAppPreferencesStore';
import { useSessionStore } from '../../store/useSessionStore';
import { MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH, type AppPreferences } from '../appPreferences';
import { vehicleTargets } from '../mavlink/vehicleProfiles';
import {
  applicationTool, type ApplicationTarget, booleanArg, enumArg, generationProperty, identifier, numberArg,
  readSessionTarget, sessionProperties, sessionRequired, stringArg,
} from './applicationArguments';
import { requireTerminalReview } from './deviceHandoffs';
import type { AutomationArguments, AutomationContext, AutomationTool } from './types';

const sections = ['live', 'logs', 'tools'] as const;
const logLevels = ['debug', 'info', 'warn', 'error'] as const;
const themes = ['system', 'dark', 'light'] as const;
const worldFrames = ['ned', 'enu'] as const;
const bodyFrames = ['frd', 'flu'] as const;
const rotationDirections = ['body-to-world', 'world-to-body'] as const;

function getPanelContext({ config, state }: Omit<ApplicationTarget, 'sessionId' | 'generation'>) {
  return { config, capabilities: state.parserDescriptors.find(parser => parser.id === config.parser.id)?.capabilities ?? null };
}

function panelInventory(target: ApplicationTarget) {
  const context = getPanelContext(target);
  const base = getAvailableBaseSessionPanels(context);
  const { sessionId, config, state } = target;
  const opened = (state.dynamicPanelsBySession[sessionId] ?? []).filter(id => SESSION_PANEL_REGISTRY[id].isAvailable(context));
  const peerId = state.selectedPeerBySession[sessionId] ?? null;
  const targets = config.parser.id === 'mavlink' ? vehicleTargets(
    state.mavlinkProtocolStatsBySession[sessionId]?.sources ?? {}, state.mavlinkParamsBySession[sessionId] ?? {},
    state.hammerDevicesBySession[sessionId] ?? {}, peerId,
  ) : [];
  const features = new Set(targets.flatMap(vehicle => vehicle.features));
  const dynamic = VEHICLE_TOOLS.filter(tool => SESSION_PANEL_REGISTRY[tool.id].isAvailable(context)
    && (!tool.liveOnly || features.has(tool.feature)));
  return { base, opened, dynamic, targets, activePanel: resolveActiveSessionPanel(state.activePanelBySession[sessionId], base, opened) };
}

function selectResource(context: AutomationContext, target: ApplicationTarget, panel: SessionPanelDescriptor) {
  const { sessionId, config } = target;
  const state = useSessionStore.getState();
  if (panel.id === 'terminal' && config.transport.kind !== 'file') requireTerminalReview(sessionId);
  panel.preload();
  if (panel.kind === 'dynamic') {
    const dynamic = VEHICLE_TOOLS.find(tool => tool.id === panel.id);
    if (!dynamic) throw new Error('The vehicle panel is unavailable.');
    state.openSessionDynamicPanel(sessionId, dynamic.id);
  } else {
    state.setSessionActivePanel(sessionId, panel.id);
  }
  context.selectSection(config.transport.kind === 'file' ? 'logs' : 'live');
  state.setActiveSession(sessionId);
}

/** A remembered live dynamic view can issue native requests as soon as it mounts. */
export function selectPassiveSessionPanel(state: ApplicationTarget['state'], sessionId: string): void {
  const config = state.sessionsById[sessionId];
  if (!config || config.transport.kind === 'file') return;
  if (config.parser.id === 'terminal') requireTerminalReview(sessionId);
  const activeId = state.activePanelBySession[sessionId];
  if (!activeId || SESSION_PANEL_REGISTRY[activeId]?.kind !== 'dynamic') return;
  const fallback = getAvailableBaseSessionPanels(getPanelContext({ config, state }))[0];
  if (fallback) state.setSessionActivePanel(sessionId, fallback.id);
}

function workspaceSelect(args: AutomationArguments, context: AutomationContext) {
  const section = enumArg(args, 'section', sections);
  if (section === 'tools') {
    if (args.sessionId !== undefined || args.generation !== undefined) throw new Error('Tools does not take a session ID.');
    const tool = args.tool === undefined ? 'overview' : enumArg(args, 'tool', ['overview', 'diagnostics']);
    context.selectTool(tool);
    return { section, tool };
  }
  if (args.tool !== undefined) throw new Error('Choose the Tools section to select an application tool.');
  const target = args.sessionId !== undefined || args.generation !== undefined ? readSessionTarget(args) : null;
  if (target && (target.config.transport.kind === 'file' ? 'logs' : 'live') !== section) {
    throw new Error('The session belongs to a different workspace.');
  }
  if (target) selectPassiveSessionPanel(target.state, target.sessionId);
  context.selectSection(section);
  const state = useSessionStore.getState();
  if (target) state.setActiveSession(target.sessionId);
  const sessionId = target?.sessionId ?? state.activeSessionId;
  if (!target && sessionId) selectPassiveSessionPanel(state, sessionId);
  return { section, sessionId };
}

function preferencesPatch(args: AutomationArguments): Partial<AppPreferences> {
  const patch: Partial<AppPreferences> = {};
  if (args.theme !== undefined) patch.theme = enumArg(args, 'theme', themes);
  if (args.restoreWorkspace !== undefined) patch.restoreWorkspace = booleanArg(args, 'restoreWorkspace');
  if (args.autoRecoveryEnabled !== undefined) patch.autoRecoveryEnabled = booleanArg(args, 'autoRecoveryEnabled');
  if (args.sidebarCollapsed !== undefined) patch.sidebarCollapsed = booleanArg(args, 'sidebarCollapsed');
  if (args.sidebarWidth !== undefined) patch.sidebarWidth = numberArg(args, 'sidebarWidth');
  if (args.plot3DWorldFrame !== undefined) patch.plot3DWorldFrame = enumArg(args, 'plot3DWorldFrame', worldFrames);
  if (args.plot3DBodyFrame !== undefined) patch.plot3DBodyFrame = enumArg(args, 'plot3DBodyFrame', bodyFrames);
  if (args.plot3DRotationDirection !== undefined) patch.plot3DRotationDirection = enumArg(args, 'plot3DRotationDirection', rotationDirections);
  if (args.appLogLevel !== undefined) patch.appLogLevel = enumArg(args, 'appLogLevel', logLevels);
  if (args.appLogLimit !== undefined) patch.appLogLimit = numberArg(args, 'appLogLimit');
  return patch;
}

export const applicationWorkspace: AutomationTool[] = [
  applicationTool('workspace_select', 'workspace', 'Show Live, Logs or Tools. Optionally select a session by ID and generation, or open Tools overview or Diagnostics.',
    { section: { enum: sections }, sessionId: identifier, generation: generationProperty, tool: { enum: ['overview', 'diagnostics'] } },
    ['section'], workspaceSelect),

  applicationTool('workspace_open_settings', 'workspace', 'Open the application Settings dialog.', {}, [], (_args, context) => {
    context.openSettings();
    return { opened: true };
  }),

  applicationTool('workspace_panels', 'workspace', 'List the available and open base and vehicle panels for one session.',
    sessionProperties, sessionRequired, args => {
      const target = readSessionTarget(args);
      const { base, dynamic, opened, activePanel } = panelInventory(target);
      return { sessionId: target.sessionId, generation: target.generation, activePanel,
        panels: [
          ...base.map(({ id, label }) => ({ id, label, scope: 'workspace', open: true })),
          ...dynamic.map(({ id, label }) => ({ id, label, scope: id === 'mavlink-shell' ? null : 'device_read', open: opened.includes(id) })),
        ] };
    }),

  applicationTool('workspace_select_panel', 'workspace', 'Open an available session panel such as Console, Messages, Plots, Log Parameters, Overview or Events.',
    { ...sessionProperties, panelId: { enum: ['terminal', 'io', 'decoded', 'plot', 'log-params', 'protocol', 'logs'] } },
    [...sessionRequired, 'panelId'], (args, context) => {
      const target = readSessionTarget(args);
      const panel = getAvailableBaseSessionPanels(getPanelContext(target)).find(panel => panel.id === args.panelId);
      if (!panel) throw new Error('The panel is unavailable for this session.');
      selectResource(context, target, panel);
      return { sessionId: target.sessionId, generation: target.generation, panelId: panel.id };
    }),

  applicationTool('workspace_select_vehicle_panel', 'device_read', 'Open an available vehicle parameters, logs, actuator, radio or tuning panel. Connected views require an explicit unambiguous device and may request telemetry.',
    { ...sessionProperties, panelId: { enum: VEHICLE_TOOLS.filter(tool => tool.id !== 'mavlink-shell').map(tool => tool.id) },
      systemId: { type: 'integer', minimum: 1, maximum: 255 }, componentId: { type: 'integer', minimum: 1, maximum: 255 },
      peerId: { anyOf: [identifier, { type: 'null' }] } },
    [...sessionRequired, 'panelId'], (args, context) => {
      const target = readSessionTarget(args);
      const panelId = stringArg(args, 'panelId');
      const { dynamic, targets } = panelInventory(target);
      const tool = dynamic.find(tool => tool.id === panelId && tool.id !== 'mavlink-shell');
      if (!tool) throw new Error('The vehicle panel is unavailable for this session and peer selection.');
      const status = target.state.sessionStatusById[target.sessionId];
      if (target.config.transport.kind !== 'file' && status === 'connecting') throw new Error('Wait for the connection to finish starting.');
      if (target.config.transport.kind !== 'file' && status === 'connected') {
        const vehicles = tool.liveOnly ? targets.filter(vehicle => vehicle.family === 'hammer') : targets;
        const vehicle = vehicles[0];
        if (vehicles.length !== 1 || !vehicle || vehicle.systemId !== args.systemId || vehicle.componentId !== args.componentId
          || (vehicle.peerId ?? null) !== args.peerId) {
          throw new Error('The panel needs one unambiguous vehicle matching the supplied systemId, componentId and peerId. Select a peer or use a device tool directly.');
        }
      }
      selectResource(context, target, SESSION_PANEL_REGISTRY[tool.id]);
      return { sessionId: target.sessionId, generation: target.generation, panelId: tool.id };
    }),

  applicationTool('workspace_close_vehicle_panel', 'workspace', 'Close an open vehicle panel and return to the default view if it was active.',
    { ...sessionProperties, panelId: { enum: VEHICLE_TOOLS.map(tool => tool.id) } },
    [...sessionRequired, 'panelId'], args => {
      const target = readSessionTarget(args);
      const { state, sessionId, generation } = target;
      const panelId = VEHICLE_TOOLS.find(tool => tool.id === args.panelId)?.id;
      if (!panelId || !state.dynamicPanelsBySession[sessionId]?.includes(panelId)) throw new Error('The vehicle panel is not open.');
      const { activePanel, base } = panelInventory(target);
      state.closeSessionDynamicPanel(sessionId, panelId);
      const nextPanel: SessionPanelTabId = activePanel === panelId ? base[0]?.id ?? 'logs' : activePanel;
      if (nextPanel !== activePanel) state.setSessionActivePanel(sessionId, nextPanel);
      return { sessionId, generation, panelId: nextPanel };
    }),

  applicationTool('workspace_open_firmware', 'device_read', 'Open the requested firmware tool. While visible, each tool scans serial ports for its bootloader; a CDC bootloader found this way stays in upgrade mode until updated or rebooted.',
    { tool: { enum: ['firmware', 'cdc-firmware'] } }, ['tool'], (args, context) => {
      const tool = enumArg(args, 'tool', ['firmware', 'cdc-firmware']);
      context.selectTool(tool);
      return { section: 'tools', tool };
    }),

  applicationTool('app_preferences_get', 'workspace', 'Read the general application, diagnostics and Plot 3D preferences.',
    {}, [], () => ({ ...useAppPreferencesStore.getState().preferences })),

  applicationTool('app_preferences_update', 'workspace', 'Change general application preferences. Omitted preferences keep their current values.',
    { theme: { enum: themes }, restoreWorkspace: { type: 'boolean' }, autoRecoveryEnabled: { type: 'boolean' },
      sidebarCollapsed: { type: 'boolean' }, sidebarWidth: { type: 'integer', minimum: MIN_SIDEBAR_WIDTH, maximum: MAX_SIDEBAR_WIDTH },
      plot3DWorldFrame: { enum: worldFrames }, plot3DBodyFrame: { enum: bodyFrames }, plot3DRotationDirection: { enum: rotationDirections },
      appLogLevel: { enum: logLevels }, appLogLimit: { enum: [200, 500, 1000, 2000] } }, [], args => {
      useAppPreferencesStore.getState().updatePreferences(preferencesPatch(args));
      return { ...useAppPreferencesStore.getState().preferences };
    }),
];
