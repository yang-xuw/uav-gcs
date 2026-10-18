import type { PlotDimension } from '../../../models/plot';

export default function PlotDimensionControl({ value, onChange }: {
  value: PlotDimension;
  onChange: (value: PlotDimension) => void;
}) {
  return <label className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-2">
    <span>Chart type</span>
    <select aria-label="Chart type" value={value} onChange={event => onChange(event.target.value as PlotDimension)}
      className="h-7 min-w-0 rounded-md border border-slate-700 bg-slate-950 px-2 text-xs text-slate-200 outline-none focus:border-emerald-500">
      <option value="2d">2D curves</option>
      <option value="3d">3D position / attitude</option>
    </select>
  </label>;
}
