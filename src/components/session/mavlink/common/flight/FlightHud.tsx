import { Gauge } from 'lucide-react';
import { useId } from 'react';
import { headingLabel, normalizeHeading } from './format';
import LastKnownTag from './LastKnownTag';

interface Props {
  roll: number | null;
  pitch: number | null;
  heading: number | null;
  /** The link is offline; values are the last ones received. */
  stale?: boolean;
}

const BANK_MARKS = [-90, -60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60, 90];
const PITCH_MARKS = Array.from({ length: 37 }, (_, index) => (index - 18) * 5).filter(angle => angle !== 0);
const CARDINALS: Record<number, string> = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' };
const finite = (value: number | null): value is number => value !== null && Number.isFinite(value);

export default function FlightHud({ roll, pitch, heading, stale = false }: Props) {
  const id = useId();
  const hasAttitude = finite(roll) && finite(pitch);
  const headingValue = finite(heading) ? normalizeHeading(heading) : null;
  const headingText = headingLabel(headingValue);
  const compassStart = Math.floor((headingValue ?? 0) / 15) * 15;

  const showStale = stale && (hasAttitude || headingValue !== null);

  return <section data-stale={showStale} className="flight-attitude flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-slate-800 bg-slate-900">
    <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-slate-800 px-4">
      <h3 className="inline-flex items-center gap-2 text-xs font-medium text-slate-300"><Gauge size={15} className="text-slate-500" /><span>Attitude{showStale && <LastKnownTag />}</span></h3>
      <span className="inline-flex items-baseline gap-2 font-mono text-sm tabular-nums text-slate-200" aria-label={`Heading ${headingText}`}>
        <span className="text-2xs text-slate-500">HDG</span>{headingText}
      </span>
    </header>
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">
      <svg viewBox="0 0 400 410" className="h-full w-full max-w-[440px]" role="img"
        aria-label={hasAttitude ? `Attitude: roll ${roll.toFixed(1)}°, pitch ${pitch.toFixed(1)}°, heading ${headingText}` : 'Attitude unavailable'}>
        <defs>
          <clipPath id={`${id}-horizon`}><circle cx="200" cy="240" r="137" /></clipPath>
          <clipPath id={`${id}-compass`}><rect x="36" y="4" width="328" height="52" /></clipPath>
          <linearGradient id={`${id}-sky`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgb(var(--attitude-sky-top))" /><stop offset="100%" stopColor="rgb(var(--attitude-sky-horizon))" />
          </linearGradient>
          <linearGradient id={`${id}-ground`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgb(var(--attitude-ground-horizon))" /><stop offset="100%" stopColor="rgb(var(--attitude-ground-bottom))" />
          </linearGradient>
        </defs>

        <line x1="36" x2="364" y1="50" y2="50" stroke="rgb(var(--color-slate-700))" />
        {headingValue !== null ? <g clipPath={`url(#${id}-compass)`}>
          {Array.from({ length: 13 }, (_, index) => compassStart + (index - 6) * 15).map(angle => {
            const degree = normalizeHeading(angle);
            const x = 200 + (angle - headingValue) * 2.4;
            return <g key={angle} transform={`translate(${x} 0)`}>
              <line y1={degree % 30 === 0 ? 37 : 42} y2="50" stroke="rgb(var(--color-slate-500))" />
              {degree % 30 === 0 && <text y="27" textAnchor="middle" fontSize="12" fontWeight={CARDINALS[degree] ? 600 : 400}
                fill={`rgb(var(--color-slate-${CARDINALS[degree] ? '200' : '500'}))`}>
                {CARDINALS[degree] ?? degree.toString().padStart(3, '0')}
              </text>}
            </g>;
          })}
          <path d="M194 54 L200 46 L206 54" className="fill-emerald-400" />
        </g> : <text x="200" y="29" textAnchor="middle" fontSize="12" fill="rgb(var(--color-slate-500))">Heading unavailable</text>}

        <circle cx="200" cy="240" r="148" fill="rgb(var(--color-slate-950))" stroke="rgb(var(--color-slate-700))" />
        <g clipPath={`url(#${id}-horizon)`}>
          {hasAttitude ? <g transform="translate(200 240)">
            {/* Pitch moves along the rolled vertical axis; the aircraft symbol stays fixed. */}
            <g transform={`rotate(${-roll})`}>
              <g transform={`translate(0 ${Math.max(-90, Math.min(90, pitch)) * 3.2})`}>
                <rect x="-600" y="-600" width="1200" height="600" fill={`url(#${id}-sky)`} />
                <rect x="-600" y="0" width="1200" height="600" fill={`url(#${id}-ground)`} />
                <line x1="-600" x2="600" stroke="rgb(var(--attitude-mark))" strokeWidth="1.5" />
                <g fill="rgb(var(--attitude-mark))" stroke="rgb(var(--attitude-mark))" strokeWidth="1" fontFamily="var(--mono)" fontSize="11">
                  {PITCH_MARKS.map(angle => {
                    const major = angle % 10 === 0;
                    const width = major ? angle % 20 === 0 ? 62 : 44 : 22;
                    const y = -angle * 3.2;
                    return <g key={angle} transform={`translate(0 ${y})`}>
                      <path d={`M${-width / 2} ${angle > 0 ? 4 : -4} V0 H${width / 2} V${angle > 0 ? 4 : -4}`}
                        fill="none" strokeDasharray={angle < 0 ? '4 3' : undefined} opacity={major ? 0.95 : 0.65} />
                      {major && <>
                        <text x={-width / 2 - 9} y="4" textAnchor="end" stroke="none">{Math.abs(angle)}</text>
                        <text x={width / 2 + 9} y="4" stroke="none">{Math.abs(angle)}</text>
                      </>}
                    </g>;
                  })}
                </g>
              </g>
            </g>
          </g> : <circle cx="200" cy="240" r="137" fill="rgb(var(--color-slate-800))" />}
        </g>

        <g stroke="rgb(var(--color-slate-400))" fill="rgb(var(--color-slate-400))">
          {BANK_MARKS.map(angle => <g key={angle} transform={`rotate(${angle} 200 240)`}>
            <line x1="200" x2="200" y1="87" y2={angle % 30 === 0 ? 74 : 80} strokeWidth={angle % 30 === 0 ? 2 : 1} />
            {[30, 60, 90].includes(Math.abs(angle)) && <text x="200" y="64" textAnchor="middle" fontSize="10" stroke="none">{Math.abs(angle)}</text>}
          </g>)}
          <path d="M194 71 L200 79 L206 71 Z" stroke="none" />
        </g>

        {hasAttitude ? <>
          <path d="M194 110 L200 101 L206 110 Z" transform={`rotate(${-roll} 200 240)`} fill="rgb(var(--attitude-aircraft))" />
          <path d="M148 240 H180 V247 M220 247 V240 H252 M196 236 H204 V244 H196 Z" fill="none"
            stroke="rgb(var(--attitude-outline))" strokeWidth="6" strokeLinejoin="round" />
          <path d="M148 240 H180 V247 M220 247 V240 H252 M196 236 H204 V244 H196 Z" fill="none"
            stroke="rgb(var(--attitude-aircraft))" strokeWidth="2.5" strokeLinejoin="round" />
        </> : <>
          <text x="200" y="236" textAnchor="middle" fontSize="14" fill="rgb(var(--color-slate-300))">No attitude data</text>
          <text x="200" y="257" textAnchor="middle" fontSize="11" fill="rgb(var(--color-slate-500))">Waiting for roll and pitch</text>
        </>}
      </svg>
    </div>
  </section>;
}
