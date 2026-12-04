import { create } from 'zustand';
import type { CdcPackageInfo } from '../../models/cdcFirmware';
import { parameterSourceKey } from '../../models/parameters';
import { useSessionStore } from '../../store/useSessionStore';
import type { BootloaderFound } from '../TauriBridge';
import type { DeviceIdentity, LiveSessionIdentity } from './deviceTarget';

interface DraftOwner {
  id: string;
  clientId: string;
  clientName: string;
}
export interface RawDraft extends DraftOwner {
  kind: 'raw';
  identity: LiveSessionIdentity;
  mode: 'text' | 'hex';
  payload: string;
  ending: 'none' | 'lf' | 'crlf';
  repeatCount: number;
  intervalMs: number;
}
export interface TerminalDraft extends DraftOwner {
  kind: 'terminal';
  identity: LiveSessionIdentity;
  text: string;
}
export interface ShellDraft extends DraftOwner {
  kind: 'shell';
  identity: DeviceIdentity;
  text: string | null;
}
export interface ActuatorDraft extends DraftOwner {
  kind: 'actuator';
  identity: DeviceIdentity;
  motors: Record<number, number>;
  servos: Record<number, number>;
  configurationSignature: string;
}
export type SessionDraft = RawDraft | TerminalDraft | ShellDraft | ActuatorDraft;

type FirmwareDraft =
  | { kind: 'px4'; path: string; port: string | null; }
  | { kind: 'cdc'; path: string; port: string | null; packageInfo: CdcPackageInfo; };
type OwnedFirmwareDraft = FirmwareDraft & DraftOwner;

interface ShellView {
  identity: DeviceIdentity;
  shellId: string;
  opened: boolean;
  error: string | null;
}

interface ActuatorView {
  identity: DeviceIdentity;
  sending: boolean;
  blocked: string;
  error: string;
}

interface HandoffStore {
  sessionDrafts: Record<string, SessionDraft>;
  firmwareDrafts: Partial<Record<FirmwareDraft['kind'], OwnedFirmwareDraft>>;
  px4Bootloader: BootloaderFound | null;
  terminalReviewBySession: Record<string, LiveSessionIdentity>;
  shellReviewBySession: Record<string, DeviceIdentity>;
  shellViews: Record<string, ShellView>;
  actuatorViews: Record<string, ActuatorView>;
}

export const useDeviceHandoffStore = create<HandoffStore>(() => ({
  sessionDrafts: {},
  firmwareDrafts: {},
  px4Bootloader: null,
  terminalReviewBySession: {},
  shellReviewBySession: {},
  shellViews: {},
  actuatorViews: {},
}));

const sessionDraftKey = (kind: SessionDraft['kind'], sessionId: string) => `${kind}:${sessionId}`;

export function sessionDraft<T extends SessionDraft['kind']>(
  state: HandoffStore, kind: T, sessionId: string, generation: number,
): Extract<SessionDraft, { kind: T; }> | undefined {
  const draft = state.sessionDrafts[sessionDraftKey(kind, sessionId)];
  return draft?.identity.generation === generation ? draft as Extract<SessionDraft, { kind: T; }> : undefined;
}

export function stageSessionDraft(draft: SessionDraft) {
  const { sessionGenerationById, sessionStatusById } = useSessionStore.getState();
  const key = sessionDraftKey(draft.kind, draft.identity.sessionId);
  useDeviceHandoffStore.setState(state => {
    const sessionDrafts = { ...Object.fromEntries(Object.entries(state.sessionDrafts).filter(([, entry]) =>
      sessionGenerationById[entry.identity.sessionId] === entry.identity.generation
      && sessionStatusById[entry.identity.sessionId] === 'connected')), [key]: draft };
    if (draft.kind === 'terminal') return {
      sessionDrafts, terminalReviewBySession: { ...state.terminalReviewBySession, [draft.identity.sessionId]: draft.identity },
    };
    if (draft.kind !== 'shell') return { sessionDrafts };
    const { sessionId } = draft.identity;
    const view = state.shellViews[sessionId];
    if (view && sameDeviceIdentity(view.identity, draft.identity)) return { sessionDrafts };
    return { sessionDrafts, shellReviewBySession: { ...state.shellReviewBySession, [sessionId]: draft.identity } };
  });
}

export function consumeSessionDraft(draft: SessionDraft): boolean {
  const state = useDeviceHandoffStore.getState();
  const key = sessionDraftKey(draft.kind, draft.identity.sessionId);
  if (state.sessionDrafts[key] !== draft) return false;
  const sessionDrafts = { ...state.sessionDrafts };
  delete sessionDrafts[key];
  useDeviceHandoffStore.setState({ sessionDrafts });
  return true;
}

export function stageFirmwareDraft(draft: OwnedFirmwareDraft) {
  useDeviceHandoffStore.setState(state => ({ firmwareDrafts: { ...state.firmwareDrafts, [draft.kind]: draft } }));
}

export function consumeFirmwareDraft(draft: OwnedFirmwareDraft): boolean {
  const state = useDeviceHandoffStore.getState();
  if (state.firmwareDrafts[draft.kind] !== draft) return false;
  const firmwareDrafts = { ...state.firmwareDrafts };
  delete firmwareDrafts[draft.kind];
  useDeviceHandoffStore.setState({ firmwareDrafts });
  return true;
}

export function revokeDeviceHandoffs(clientId?: string) {
  // Retain input gates so dismissing a remote draft cannot enable a terminal or open a shell.
  useDeviceHandoffStore.setState(state => ({
    sessionDrafts: Object.fromEntries(Object.entries(state.sessionDrafts).filter(([, draft]) => clientId !== undefined && draft.clientId !== clientId)),
    firmwareDrafts: Object.fromEntries(Object.entries(state.firmwareDrafts).filter(([, draft]) => clientId !== undefined && draft.clientId !== clientId)),
  }));
}

export function sameDeviceIdentity(left: DeviceIdentity, right: DeviceIdentity) {
  return left.sessionId === right.sessionId && left.generation === right.generation && left.peerConnectedAtMs === right.peerConnectedAtMs
    && parameterSourceKey(left) === parameterSourceKey(right);
}

export function reportShellView(view: ShellView) {
  useDeviceHandoffStore.setState(state => ({ shellViews: { ...state.shellViews, [view.identity.sessionId]: view } }));
}

export function requireTerminalReview(sessionId: string) {
  const session = useSessionStore.getState();
  if (!Object.hasOwn(session.sessionsById, sessionId) || session.sessionsById[sessionId].parser.id !== 'terminal') return;
  const generation = session.sessionGenerationById[sessionId] ?? 0;
  useDeviceHandoffStore.setState(state => state.terminalReviewBySession[sessionId] ? state : ({
    terminalReviewBySession: { ...state.terminalReviewBySession, [sessionId]: { sessionId, generation } },
  }));
}

export function authorizeTerminalView(identity: LiveSessionIdentity) {
  useDeviceHandoffStore.setState(state => {
    if (state.terminalReviewBySession[identity.sessionId] !== identity) return state;
    const terminalReviewBySession = { ...state.terminalReviewBySession };
    delete terminalReviewBySession[identity.sessionId];
    return { terminalReviewBySession };
  });
}

export function authorizeShellView(identity: DeviceIdentity) {
  useDeviceHandoffStore.setState(state => {
    if (state.shellReviewBySession[identity.sessionId] !== identity) return state;
    const shellReviewBySession = { ...state.shellReviewBySession };
    delete shellReviewBySession[identity.sessionId];
    return { shellReviewBySession };
  });
}

export function closeShellView(sessionId: string, shellId: string) {
  useDeviceHandoffStore.setState(state => {
    if (state.shellViews[sessionId]?.shellId !== shellId) return state;
    const shellViews = { ...state.shellViews };
    delete shellViews[sessionId];
    return { shellViews };
  });
}

export function reportActuatorView(view: ActuatorView): () => void {
  const { sessionId } = view.identity;
  useDeviceHandoffStore.setState(state => ({ actuatorViews: { ...state.actuatorViews, [sessionId]: view } }));
  return () => useDeviceHandoffStore.setState(state => {
    if (state.actuatorViews[sessionId] !== view) return state;
    const actuatorViews = { ...state.actuatorViews };
    delete actuatorViews[sessionId];
    return { actuatorViews };
  });
}

export function reportPx4Bootloader(px4Bootloader: BootloaderFound | null) {
  useDeviceHandoffStore.setState({ px4Bootloader });
}
