import { Check, MoreHorizontal, RefreshCw, Square } from 'lucide-react';
import { RADIO_KEYS, radioField } from '../../../../../models/mavlink/hammer/radio';
import { configurationValue } from '../../../../../services/mavlink/hammer/parameters/numericConfiguration';
import ConfigurationMenu from '../../common/parameters/ConfigurationMenu';
import type { ParameterDevice } from '../../common/parameters/useParameterDevice';
import { ChannelRow, InputBar, RadioNumber, RadioSection, ReceiverSettings } from './RadioFields';
import RadioModes from './RadioModes';
import ConfigurationChanges from '../configuration/ConfigurationChanges';
import ConfigurationToolbar, { CONFIGURATION_ICON_BUTTON } from '../configuration/ConfigurationToolbar';
import Button from '../../../../ui/Button';
import { useRadioConfiguration } from './useRadioConfiguration';
import './RadioPanel.css';

export default function RadioPanel({ device }: { device: ParameterDevice }) {
  const radio = useRadioConfiguration(device);
  const { snapshot, values, disabled, edit, draft, telemetry, batch, saving, block } = radio;
  const controls = { snapshot, values, disabled, edit };
  const changeCount = Object.keys(radio.edits).length, view = draft?.view ?? 'mapping';
  const used = new Set(RADIO_KEYS.filter(key => radioField(key).channel).map(key => configurationValue(snapshot, values, key)));
  const progressCount = batch?.items.filter(item => ['saved', 'verified'].includes(item.state)).length ?? 0;
  const progress = batch?.state === 'checking' ? 'Checking current values…' : batch?.state === 'verifying' ? 'Verifying saved values…' : `Saving ${progressCount} / ${batch?.items.length ?? 0}`;
  const status = saving ? progress : device.loading ? `Reading parameters… ${device.activity?.received ?? 0} / ${device.activity?.total ?? 0}`
    : device.activity?.state === 'error' ? device.activity.message ?? 'Parameter read failed' : block || (batch?.state === 'complete' ? 'Saved and verified' : batch?.message);
  return <div className="radio-workspace flex h-full min-h-0 flex-col bg-slate-950 text-slate-200">
    <ConfigurationToolbar status={<>
      {status && <span>{status}</span>}
      {radio.definitionChanged && <button type="button" disabled={device.busy} onClick={radio.reset} className="text-emerald-400">Discard local changes</button>}
      {draft?.needsRestart && <span className="text-amber-400">Receiver settings require restart</span>}
    </>}>
      {device.sources.length > 1 && <select aria-label="Radio device" className="radio-select max-w-44" value={device.source?.key ?? ''} onChange={event => device.setSourceChoice(event.target.value)}>{device.sources.map(source => <option key={source.key} value={source.key}>{source.label}</option>)}</select>}
      <ConfigurationMenu label="Radio configuration changes" width={410} button={<span className={`text-xs ${radio.issues.length || radio.conflicts.length ? 'text-amber-400' : 'text-slate-400'}`}>{changeCount ? `${changeCount} changed` : 'Changes'}</span>} className="inline-flex h-8 items-center rounded-md px-2 hover:bg-slate-800">{close => <ConfigurationChanges configuration={radio} close={close} />}</ConfigurationMenu>
      <button type="button" aria-label="Read radio configuration" title="Read configuration" disabled={device.busy || !device.live || !device.peerConnected || !device.source} onClick={() => void device.refresh()} className={CONFIGURATION_ICON_BUTTON}><RefreshCw size={15} className={device.loading ? 'animate-spin' : ''} /></button>
      <ConfigurationMenu label="Receiver settings" width={310} button={<MoreHorizontal size={17} />} className={CONFIGURATION_ICON_BUTTON}>{close => <><ReceiverSettings {...controls} />
        {changeCount > 0 && <button type="button" disabled={device.busy || !radio.readReady} className="mt-4 text-xs text-slate-400 disabled:opacity-40" onClick={() => { radio.reset(); close(); }}>Discard local changes</button>}
        {draft?.needsRestart && <button type="button" className="mt-4 block text-xs text-slate-400" onClick={() => radio.updateView({ needsRestart: false })}>Dismiss restart reminder</button>}
      </>}</ConfigurationMenu>
      {saving ? <Button size="sm" onClick={radio.stop} icon={<Square size={12} />}>Stop saving</Button>
        : <Button variant="primary" size="sm" disabled={Boolean(block) || !changeCount} title={block || 'Save changed parameters'} onClick={() => void radio.submit()} icon={<Check size={13} />}>Save changes</Button>}
    </ConfigurationToolbar>
    <div className="radio-content min-h-0 flex-1">
      <section className="radio-editor plot-scrollbar min-w-0 overflow-y-auto px-6 py-5">
        <nav className="radio-segments" aria-label="Radio sections">{(['mapping', 'modes', 'tilt'] as const).map(item => <button type="button" key={item} aria-pressed={view === item} onClick={() => radio.updateView({ view: item })}>{item === 'mapping' ? 'Mapping' : item === 'modes' ? 'Flight modes' : 'Tilt controls'}</button>)}</nav>
        {radio.readReady && Object.keys(snapshot.fields).length === 0 && <p className="mt-5 text-xs text-amber-400">This firmware does not expose the new rc parameters.</p>}
        {view === 'mapping' && <><RadioSection>Primary controls</RadioSection>{(['roll', 'pitch', 'throttle', 'yaw'] as const).map(key => <ChannelRow key={key} {...controls} fieldKey={key} channels={telemetry.channels} />)}
          <RadioSection>Switches</RadioSection>{(['mode', 'arm', 'actuation', 'kill'] as const).map(key => <ChannelRow key={key} {...controls} fieldKey={key} channels={telemetry.channels} />)}</>}
        {view === 'modes' && <RadioModes {...controls} channels={telemetry.channels} editor={draft?.modeEditor ?? 'six'} setEditor={modeEditor => radio.updateView({ modeEditor })} />}
        {view === 'tilt' && <><RadioSection>Independent tilt inputs</RadioSection>{(['tiltRoll', 'tiltPitch'] as const).map(key => <ChannelRow key={key} {...controls} fieldKey={key} channels={telemetry.channels} />)}
          <RadioSection>Tilt switches</RadioSection><ChannelRow {...controls} fieldKey="reuse" channels={telemetry.channels} />
          <ChannelRow {...controls} fieldKey="tiltReset" channels={telemetry.channels} />
          <p className="mt-1 text-2xs text-slate-500">Use the reset switch to zero the Roll and Pitch attitude targets in full actuation.</p>
          <RadioSection>Target angle rate</RadioSection><div className="radio-rate-row"><span className="text-xs text-slate-300">Rate limit</span>{(['Roll', 'Pitch'] as const).map((label, index) => <div key={label}><span className="radio-field-label">{label}</span><RadioNumber {...controls} fieldKey="tiltRate" label={`${label} rate limit`} index={index} unit="°/s" scale={180 / Math.PI} /></div>)}</div>
          <p className="mt-4 text-2xs text-slate-500">Full actuation · Attitude, Altitude and Position modes</p>
        </>}
      </section>
      <aside className="radio-monitor plot-scrollbar overflow-y-auto border-l border-slate-800 bg-slate-900/20 px-5 py-6" aria-label="Receiver input monitor">
        <div className="flex items-center justify-between gap-2"><h4 className="text-xs font-medium">Input monitor</h4><span className={`h-1.5 w-1.5 rounded-full ${telemetry.receiving ? 'bg-emerald-400' : 'bg-slate-600'}`} /></div>
        <p className="mt-1 text-2xs text-slate-500">{telemetry.status}</p>
        <div className="mt-6 flex justify-between text-2xs text-slate-500"><span>CHANNEL</span><span>μs</span></div>
        <div className="radio-monitor-rows mt-2">{telemetry.channels.map((value, index) => <div key={index} className="radio-monitor-row" data-used={used.has(index + 1)}>
          <span className="w-8 shrink-0 font-mono text-2xs text-slate-400">CH{index + 1}</span><InputBar value={value} label={`CH${index + 1} raw input`} />
        </div>)}</div>
      </aside>
    </div>
  </div>;
}
