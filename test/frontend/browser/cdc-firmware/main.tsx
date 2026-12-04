import { mockIPC } from '@tauri-apps/api/mocks';
import { emit } from '@tauri-apps/api/event';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../../src/index.css';
import ToolsWorkspace, { type ToolView } from '../../../../src/components/ToolsWorkspace';
import WorkspaceSidebar from '../../../../src/components/WorkspaceSidebar';
import ConfirmDialogHost from '../../../../src/components/ui/ConfirmDialogHost';
import { applyTheme } from '../../../../src/services/theme';
import type { CdcFirmwareSnapshot } from '../../../../src/models/cdcFirmware';
import { cdcDevice, cdcPackage, cdcSnapshot } from '../../fixtures/cdcFirmware';

let status = cdcSnapshot();
const commands: string[] = [];
const filePath = 'C:\\firmware\\flying_hammer_app.pkg';
async function update(patch: Partial<CdcFirmwareSnapshot>) {
  const message = patch.message ?? status.message;
  status = { ...status, ...patch, revision: status.revision + 1,
    logs: [...status.logs, { timestampMs: Date.now(), level: patch.stage === 'committed' ? 'warn' : 'info', message }] };
  await emit('cdc-firmware-status', structuredClone(status));
  return structuredClone(status);
}
mockIPC(async (command, input) => {
  commands.push(command);
  const args = input as { action?: string };
  switch (command) {
    case 'list_serial_ports': return [{ name: 'COM9', port_type: 'Flying Hammer Bootloader · CAFE:1004' }];
    case 'plugin:dialog|open': return filePath;
    case 'inspect_cdc_firmware_package': return cdcPackage;
    case 'cdc_firmware_status': return structuredClone(status);
    case 'start_cdc_firmware_task':
      if (args.action === 'inspect') return update({ running: false, action: 'inspect', stage: 'ready', device: cdcDevice,
        portName: 'COM9', message: 'CDC bootloader information received.' });
      return update({ running: true, action: 'update', stage: 'waiting', percent: 0, package: cdcPackage,
        message: 'Waiting for the CDC bootloader. Reset or reconnect the device now.' });
    case 'start_cdc_detection':
      if (status.running) throw new Error('CDC detection started during an update');
      // Detection reports a handshaken bootloader without adding task log lines.
      setTimeout(() => {
        status = { ...status, revision: status.revision + 1, device: cdcDevice, portName: 'COM9' };
        void emit('cdc-firmware-status', structuredClone(status));
      }, 0);
      return;
    case 'stop_cdc_detection': return;
    case 'cancel_cdc_firmware_task': return update({ cancelRequested: true, message: 'Waiting for ABORT acknowledgement.' });
    case 'start_bootloader_detection':
      if (status.running) throw new Error('PX4 detection started during the CDC update');
      return;
    case 'stop_bootloader_detection': return;
    case 'bootloader_flash_status': return null;
    default: throw new Error(`Unexpected preview command: ${command}`);
  }
}, { shouldMockEvents: true });
applyTheme('dark');

export function Preview() {
  const [activeTool, setActiveTool] = useState<ToolView>('cdc-firmware');
  const [firmwareOpened, setFirmwareOpened] = useState(false);
  const [firmwareFlashing, setFirmwareFlashing] = useState(false);
  const [cdcRunning, setCdcRunning] = useState(false);
  return <div className="fixed inset-0 flex flex-col bg-slate-950 text-slate-100">
    <header className="flex h-12 shrink-0 items-center border-b border-slate-800 bg-slate-900 px-5 text-sm font-semibold text-emerald-400">UAV GCS</header>
    <div className="flex min-h-0 flex-1">
      <WorkspaceSidebar section="tools" onSelectSection={() => {}} onCreate={() => {}} onEdit={() => {}}
        activeTool={activeTool} firmwareFlashing={firmwareFlashing} cdcFirmwareRunning={cdcRunning}
        onSelectTool={tool => { setActiveTool(tool); if (tool === 'firmware') setFirmwareOpened(true); }}
        sidebarCollapsed={false} sidebarWidth={256} onSidebarWidthChange={() => {}} onToggleSidebar={() => {}} onOpenSettings={() => {}} />
      <div className="min-w-0 flex-1"><ToolsWorkspace activeTool={activeTool} firmwareOpened={firmwareOpened}
        firmwareActive={activeTool === 'firmware'} firmwareFlashing={firmwareFlashing} onFirmwareFlashingChange={setFirmwareFlashing}
        cdcFirmwareOpened cdcFirmwareActive={activeTool === 'cdc-firmware'} cdcFirmwareRunning={cdcRunning} onCdcFirmwareRunningChange={setCdcRunning} /></div>
    </div>
    <ConfirmDialogHost />
  </div>;
}
createRoot(document.getElementById('root')!).render(<Preview />);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function settle() { await frame(); await frame(); await frame(); }
async function until(check: () => boolean) { for (let index = 0; index < 180; index++) { if (check()) return; await frame(); } throw new Error('UI did not become ready'); }
// Both firmware panels stay mounted; only the visible one owns a given label.
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find(button => button.offsetParent !== null && button.textContent?.trim() === label)!;
const toolButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.startsWith(label))!;
async function run() {
  const result: Record<string, unknown> = {};
  const assert = (value: boolean, message: string) => { if (!value) throw new Error(message); };
  try {
    await until(() => Boolean(button('Browse')));
    assert(Boolean(toolButton('PX4 Firmware Flash') && toolButton('CDC Firmware Update')), 'Parallel firmware entries are missing');
    result.parallelEntries = true;
    button('Browse').click(); await until(() => Boolean(document.body.textContent?.includes('CRC32 / SHA-256 verified')));
    assert(!button('Start update').disabled, 'Validated package did not enable upload'); result.validation = true;
    await until(() => Boolean(document.body.textContent?.includes('Installed version'))); result.autoDetection = true;
    button('Start update').click(); await until(() => Boolean(button('Cancel')));
    await update({ running: true, stage: 'transferring', percent: 50, message: 'Writing firmware: 384 / 768 KiB · 180.0 KiB/s' }); await settle();
    toolButton('PX4 Firmware Flash').click(); await until(() => Boolean(button('Start update'))); await settle();
    assert(button('Start update').disabled, 'PX4 flash was enabled during CDC transfer');
    assert(!commands.includes('start_bootloader_detection'), 'PX4 scan interfered with CDC'); result.mutualExclusion = true;
    await update({ running: true, stage: 'verifying', percent: 100, message: 'Waiting for the device to verify and commit the firmware…' }); await settle();
    toolButton('CDC Firmware Update').click(); await settle();
    assert(document.querySelector<HTMLInputElement>('#cdc-package')?.value === filePath, 'Navigation lost the selected package');
    assert(document.body.textContent?.includes('Verifying and committing') === true && Boolean(button('Cancel')), '100% body transfer was treated as complete');
    result.persistence = true;
    await update({ running: false, stage: 'committed', percent: 100, committed: true, rebootConfirmed: false,
      device: { ...cdcDevice, state: 6, nextOffset: cdcPackage.payloadSize, transferId: 81, installedFirmwareVersion: cdcPackage.firmwareVersion },
      message: 'Firmware is verified and committed. Reboot acknowledgement was not received.' }); await settle();
    assert(document.body.textContent?.includes('Committed · reboot unconfirmed') === true, 'Commit result was lost');
    assert(Boolean(button('Reboot device')) && !button('Reboot device').disabled, 'Reboot recovery action is missing'); result.commitVsReboot = true;
    assert(document.querySelectorAll('[role="alert"]').length === 0, 'Unexpected UI error');
    applyTheme('light'); await settle(); assert(document.documentElement.dataset.theme === 'light', 'Light theme failed');
    applyTheme('dark'); await settle(); result.theme = true;
    assert(document.body.scrollWidth <= innerWidth, 'UI overflows the viewport');
    result.passed = true;
  } catch (error) { result.passed = false; result.error = String(error); }
  await settle();
  const native = window as unknown as { webkit?: { messageHandlers?: { result?: { postMessage: (message: string) => void } } } };
  native.webkit?.messageHandlers?.result?.postMessage(JSON.stringify(result));
}
Object.assign(window, { previewReady: true, runBenchmark: run });
