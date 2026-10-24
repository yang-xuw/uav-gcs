import { actuatorCode, sameActuator, type ActuatorConfiguration, type ActuatorSelection, type BoardProfile } from '../../../../models/actuators';
import { activeSelections } from '../../../../services/actuators/configuration';

export default function OutputMap({ board, config, selected, onSelect, onAssign, disabled }: {
  board?: BoardProfile; config: ActuatorConfiguration; selected: ActuatorSelection | null;
  onSelect: (owner: ActuatorSelection) => void; onAssign: (port: number) => void; disabled: boolean;
}) {
  if (!board) return <div className="flex flex-1 items-center justify-center p-6 text-sm text-slate-500">Select a board profile in Output settings.</div>;
  const owners = activeSelections(config);
  const portOf = (owner: ActuatorSelection) => owner.kind === 'motor' ? config.motors[owner.index].port : config.servos[owner.index].port;
  return <div className="plot-scrollbar flex min-h-0 flex-1 flex-col justify-center gap-7 overflow-auto p-6" aria-label="Output connections">
    {board.groups.map(group => {
      const occupants = owners.filter(owner => group.ports.includes(portOf(owner)));
      const protocols = new Set(occupants.map(owner => owner.kind));
      const rates = new Set(occupants.filter(owner => owner.kind === 'servo').map(owner => config.servos[owner.index].frequency));
      const conflict = protocols.size > 1 || rates.size > 1;
      const rate = !occupants.length ? 'Unassigned' : protocols.has('motor') ? `DShot${config.dshot}` : `PWM · ${[...rates].join('/')} Hz`;
      return <section key={group.name}><div className={`mb-3 flex justify-between text-2xs ${conflict ? 'text-amber-400' : 'text-slate-500'}`}><span>OUT{group.ports[0]}—{group.ports.at(-1)}</span><span>{group.name} · {conflict ? 'Conflict' : rate}</span></div>
        <div className="grid grid-cols-4 gap-2">{group.ports.map(port => {
          const assigned = owners.filter(owner => portOf(owner) === port), owner = assigned[0];
          const supported = selected?.kind !== 'motor' || group.motorPorts.includes(port);
          const selectedHere = owner && sameActuator(owner, selected);
          return <button key={port} type="button" onClick={() => owner ? onSelect(owner) : onAssign(port)} disabled={!owner && (disabled || !selected || !supported)}
            title={owner ? `Select ${assigned.map(actuatorCode).join(', ')}` : !supported ? 'PWM only' : selected ? `Assign ${actuatorCode(selected)} to OUT${port}` : 'Select an actuator first'}
            className={`rounded-lg border p-3 text-left disabled:opacity-35 ${assigned.length > 1 ? 'border-amber-700 bg-amber-500/5' : selectedHere ? 'border-emerald-600 bg-emerald-500/10' : 'border-slate-800 bg-slate-900/60 hover:border-slate-600'}`}>
            <span className="block text-xs text-slate-200">OUT{port}</span><span className={`mt-2 block truncate text-2xs ${selectedHere ? 'text-emerald-400' : 'text-slate-500'}`}>{owner ? assigned.map(actuatorCode).join(', ') : group.motorPorts.includes(port) ? 'Available' : 'PWM only'}</span>
          </button>;
        })}</div>
      </section>;
    })}
  </div>;
}
