import { Box, Clipboard, Info, Monitor, PanelsTopLeft, RotateCcw, ScrollText } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { AppRuntimeInfo } from '../models/session';
import type { BodyFrame, RotationDirection, WorldFrame } from '../models/spatialPlot';
import type { AppLogLevel, ThemePreference } from '../services/appPreferences';
import { getAppRuntimeInfo } from '../services/SessionBridge';
import { useAppLogStore } from '../store/useAppLogStore';
import { useAppPreferencesStore } from '../store/useAppPreferencesStore';
import { showToast } from '../store/useToastStore';
import Button from './ui/Button';
import Modal from './ui/Modal';

interface Props {
  open: boolean;
  onClose: () => void;
}

interface SettingSectionProps {
  icon: typeof Monitor;
  title: string;
  description: string;
  children: ReactNode;
}

function SettingSection({ icon: Icon, title, description, children }: SettingSectionProps) {
  return (
    <section className="grid grid-cols-[180px_minmax(0,1fr)] gap-8 border-b border-slate-800 px-6 py-5 last:border-b-0 max-[760px]:grid-cols-1 max-[760px]:gap-4 max-[760px]:px-4">
      <div>
        <div className="flex items-center gap-2 text-sm font-medium text-slate-200">
          <Icon size={15} className="text-slate-500" />
          {title}
        </div>
        <p className="mt-1.5 text-xs leading-5 text-slate-600">{description}</p>
      </div>
      <div className="space-y-5">{children}</div>
    </section>
  );
}

function SettingRow({
  label,
  description,
  children,
}: {
  label: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-6 max-[560px]:items-start max-[560px]:gap-3">
      <div className="min-w-0">
        <div className="text-sm text-slate-300">{label}</div>
        <div className="mt-0.5 text-xs leading-5 text-slate-600">{description}</div>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ value: T; label: string; }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={`h-7 rounded-md px-2.5 text-xs font-medium transition-colors ${value === option.value
            ? 'bg-slate-700 text-slate-100'
            : 'text-slate-500 hover:text-slate-300'
            }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (checked: boolean) => void; label: string; }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-6 w-11 rounded-full border transition-colors ${checked
        ? 'border-emerald-600 bg-emerald-700'
        : 'border-slate-700 bg-slate-800'
        }`}
    >
      <span
        className={`absolute left-[3px] top-[3px] h-4 w-4 rounded-full bg-slate-100 shadow-sm transition-transform ${checked ? 'translate-x-5' : 'translate-x-0'
          }`}
      />
    </button>
  );
}

export default function SettingsDialog({ open, onClose }: Props) {
  const preferences = useAppPreferencesStore((state) => state.preferences);
  const updatePreferences = useAppPreferencesStore((state) => state.updatePreferences);
  const resetPreferences = useAppPreferencesStore((state) => state.resetPreferences);
  const [runtimeInfo, setRuntimeInfo] = useState<AppRuntimeInfo | null>(null);

  useEffect(() => {
    if (!open || runtimeInfo) return;
    void getAppRuntimeInfo()
      .then(setRuntimeInfo)
      .catch(() => setRuntimeInfo(null));
  }, [open, runtimeInfo]);

  const copyDiagnosticInfo = async () => {
    const info = [
      'uav-gcs v1.0',
      `Build: ${runtimeInfo?.packageVersion ?? 'unavailable'}`,
      `Platform: ${runtimeInfo ? `${runtimeInfo.platform} ${runtimeInfo.architecture}` : 'unavailable'}`,
      `App data: ${runtimeInfo?.appDataDir ?? 'unavailable'}`,
      `Documents: ${runtimeInfo?.documentsDir ?? 'unavailable'}`,
      `User agent: ${navigator.userAgent}`,
      `Preferences: ${JSON.stringify(preferences)}`,
      `Diagnostic entries: ${useAppLogStore.getState().entries.length}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(info);
      showToast({ tone: 'success', title: 'Diagnostic info copied' });
    } catch (caught) {
      showToast({
        tone: 'error',
        title: 'Could not copy diagnostic info',
        message: caught instanceof Error ? caught.message : String(caught),
      });
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Settings"
      description="Application-wide preferences are saved automatically."
      widthClassName="w-[720px]"
    >
      <SettingSection
        icon={Monitor}
        title="Appearance"
        description="Adjust the application theme."
      >
        <SettingRow label="Theme" description="Follow the operating system or use a fixed theme.">
          <SegmentedControl<ThemePreference>
            value={preferences.theme}
            onChange={(theme) => updatePreferences({ theme })}
            options={[
              { value: 'system', label: 'System' },
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
            ]}
          />
        </SettingRow>
      </SettingSection>

      <SettingSection
        icon={PanelsTopLeft}
        title="Workspace"
        description="Control how the application opens and uses screen space."
      >
        <SettingRow label="Restore last workspace" description="Return to the last Live, Logs, or Tools view at startup.">
          <Toggle
            checked={preferences.restoreWorkspace}
            onChange={(restoreWorkspace) => updatePreferences({ restoreWorkspace })}
            label="Restore last workspace"
          />
        </SettingRow>
        <SettingRow label="Crash recovery snapshots" description="Every minute, save connected live-session data so it can be recovered after an unexpected exit. Disabled by default.">
          <Toggle
            checked={preferences.autoRecoveryEnabled}
            onChange={(autoRecoveryEnabled) => updatePreferences({ autoRecoveryEnabled })}
            label="Crash recovery snapshots"
          />
        </SettingRow>
        <SettingRow label="Collapse resource sidebar" description="Keep only the primary navigation rail visible.">
          <Toggle
            checked={preferences.sidebarCollapsed}
            onChange={(sidebarCollapsed) => updatePreferences({ sidebarCollapsed })}
            label="Collapse resource sidebar"
          />
        </SettingRow>
      </SettingSection>

      <SettingSection
        icon={Box}
        title="3D Plot"
        description="Defaults for data without a known coordinate convention. Standard MAVLink references use their message definitions."
      >
        <SettingRow label="World axes" description="NED: North / East / Down. ENU: East / North / Up (Z up).">
          <select
            aria-label="Default 3D world axes"
            value={preferences.plot3DWorldFrame}
            onChange={(event) => updatePreferences({ plot3DWorldFrame: event.target.value as WorldFrame })}
            className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-300 outline-none focus:border-emerald-600"
          >
            <option value="ned">NED</option>
            <option value="enu">XYZ / ENU</option>
          </select>
        </SettingRow>
        <SettingRow label="Body axes" description="FRD: Forward / Right / Down. FLU: Forward / Left / Up.">
          <select
            aria-label="Default 3D body axes"
            value={preferences.plot3DBodyFrame}
            onChange={(event) => updatePreferences({ plot3DBodyFrame: event.target.value as BodyFrame })}
            className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-300 outline-none focus:border-emerald-600"
          >
            <option value="frd">FRD</option>
            <option value="flu">FLU</option>
          </select>
        </SettingRow>
        <SettingRow label="Rotation" description="Direction of the attitude rotation.">
          <select
            aria-label="Default 3D rotation direction"
            value={preferences.plot3DRotationDirection}
            onChange={(event) => updatePreferences({ plot3DRotationDirection: event.target.value as RotationDirection })}
            className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-300 outline-none focus:border-emerald-600"
          >
            <option value="body-to-world">Body → World</option>
            <option value="world-to-body">World → Body</option>
          </select>
        </SettingRow>
      </SettingSection>

      <SettingSection
        icon={ScrollText}
        title="Diagnostics"
        description="Limit application events retained in memory for this run."
      >
        <SettingRow label="Minimum log level" description="Events below this level are not collected.">
          <select
            value={preferences.appLogLevel}
            onChange={(event) => updatePreferences({ appLogLevel: event.target.value as AppLogLevel })}
            className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-300 outline-none focus:border-emerald-600"
          >
            <option value="debug">Debug</option>
            <option value="info">Info</option>
            <option value="warn">Warning</option>
            <option value="error">Error</option>
          </select>
        </SettingRow>
        <SettingRow label="Retained entries" description="Older diagnostic events are discarded automatically.">
          <select
            value={preferences.appLogLimit}
            onChange={(event) => updatePreferences({ appLogLimit: Number(event.target.value) })}
            className="h-8 rounded-lg border border-slate-700 bg-slate-950 px-2.5 text-xs text-slate-300 outline-none focus:border-emerald-600"
          >
            <option value={200}>200</option>
            <option value={500}>500</option>
            <option value={1000}>1,000</option>
            <option value={2000}>2,000</option>
          </select>
        </SettingRow>
      </SettingSection>

      <SettingSection
        icon={Info}
        title="About"
        description="Build, platform, and local storage information for support."
      >
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4">
          <div className="flex items-baseline justify-between gap-4">
            <div className="text-sm font-semibold text-slate-200">uav-gcs v1.0</div>
            <div className="font-mono text-xs text-slate-600">
              build {runtimeInfo?.packageVersion ?? '…'}
            </div>
          </div>
          <dl className="mt-4 grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
            <dt className="text-slate-600">Platform</dt>
            <dd className="text-slate-400">
              {runtimeInfo ? `${runtimeInfo.platform} · ${runtimeInfo.architecture}` : 'Loading…'}
            </dd>
            <dt className="text-slate-600">App data</dt>
            <dd className="truncate font-mono text-slate-500" title={runtimeInfo?.appDataDir}>
              {runtimeInfo?.appDataDir ?? 'Loading…'}
            </dd>
            <dt className="text-slate-600">Documents</dt>
            <dd className="truncate font-mono text-slate-500" title={runtimeInfo?.documentsDir}>
              {runtimeInfo?.documentsDir ?? 'Loading…'}
            </dd>
          </dl>
          <Button
            size="sm"
            className="mt-4"
            icon={<Clipboard size={13} />}
            onClick={() => void copyDiagnosticInfo()}
          >
            Copy Diagnostic Info
          </Button>
        </div>
      </SettingSection>

      <footer className="flex items-center justify-between gap-4 border-t border-slate-800 bg-slate-950/50 px-6 py-4 max-[560px]:items-start max-[560px]:px-4">
        <span className="text-xs text-slate-600">Safety confirmations remain enabled for flight controls.</span>
        <Button
          size="sm"
          variant="ghost"
          icon={<RotateCcw size={13} />}
          onClick={resetPreferences}
        >
          Restore Defaults
        </Button>
      </footer>
    </Modal>
  );
}
