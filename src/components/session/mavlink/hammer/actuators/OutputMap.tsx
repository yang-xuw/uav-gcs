import { actuatorCode, sameActuator, type ActuatorCapabilities, type ActuatorConfiguration, type ActuatorSelection } from '../../../../../models/mavlink/hammer/actuators';
import { actuatorProtocol, groupAssignments, groupConflicts, outputAssignments } from '../../../../../services/mavlink/hammer/actuators/capabilities';

export default function OutputMap({ capabilities, config, selected, onSelect, onAssign, disabled }: {
  capabilities?: ActuatorCapabilities; config: ActuatorConfiguration; selected: ActuatorSelection | null;
  onSelect: (owner: ActuatorSelection) => void; onAssign: (port: number) => void; disabled: boolean;
}) {
  if (!capabilities) return <div className="flex flex-1 items-center justify-center p-6 text-sm text-slate-500">Output capabilities unavailable.</div>;
  const assignments = outputAssignments(config);
  return <div className="plot-scrollbar flex min-h-0 flex-1 flex-col justify-center gap-7 overflow-auto p-6" aria-label="Output connections">
    {capabilities.groups.map(group => {
      const ports = capabilities.ports.filter(port => port.group === group.id);
      if (!ports.length) return null;
      const occupants = groupAssignments(capabilities, group, assignments), issues = groupConflicts(group, occupants);
      const conflict = issues.mixedProtocol || issues.unequalRates.length > 0;
      const rates = [...new Set(occupants.map(item => item.protocol === 'dshot' ? `DShot${item.rate}` : `PWM · ${item.rate} Hz`))].join(' / ');
      return <section key={group.id}>
        <div className={`mb-3 flex justify-between gap-3 text-2xs ${conflict ? 'text-amber-400' : 'text-slate-500'}`}><span>Group {group.id}</span><span>{conflict ? 'Conflict' : rates || 'Unassigned'}</span></div>
        <div className="grid grid-cols-4 gap-2">{ports.map(port => {
          const assigned = occupants.filter(item => item.port === port.id), owner = assigned[0]?.owner;
          const supported = selected && port.protocols.includes(actuatorProtocol(selected.kind));
          const selectedHere = assigned.some(item => sameActuator(item.owner, selected));
          const duplicate = capabilities.limits.exclusivePorts && assigned.length > 1;
          return <button key={port.id} type="button" onClick={() => owner ? onSelect(owner) : onAssign(port.id)} disabled={!owner && (disabled || !selected || !supported)}
            title={owner ? `Select ${assigned.map(item => actuatorCode(item.owner)).join(', ')}` : !supported ? `Supports ${port.protocols.join(', ')}` : selected ? `Assign ${actuatorCode(selected)} to ${port.name}` : 'Select an actuator first'}
            className={`rounded-lg border p-3 text-left disabled:opacity-35 ${duplicate ? 'border-amber-700 bg-amber-500/5' : selectedHere ? 'border-emerald-600 bg-emerald-500/10' : 'border-slate-800 bg-slate-900/60 hover:border-slate-600'}`}>
            <span className="block truncate text-xs text-slate-200">{port.name}</span><span className={`mt-2 block truncate text-2xs ${selectedHere ? 'text-emerald-400' : 'text-slate-500'}`}>{owner ? assigned.map(item => actuatorCode(item.owner)).join(', ') : port.protocols.map(protocol => protocol.toUpperCase()).join(' / ')}</span>
          </button>;
        })}</div>
      </section>;
    })}
    {!capabilities.ports.length && <p className="text-center text-xs text-slate-500">No output ports reported by this device.</p>}
  </div>;
}
