import { useUavStore } from '../store/useUavStore';

const PITCH_PX_PER_DEGREE = 2;

export default function HudView() {
  const { roll, pitch, alt } = useUavStore((state) => state.telemetry);

  return (
    <div className="bg-slate-800 p-4 rounded-xl border border-slate-700 flex flex-col items-center shadow-lg shrink-0">
      <h3 className="text-slate-400 font-semibold mb-4 w-full text-left text-sm tracking-wider">ATTITUDE HUD</h3>
      
      <div className="relative w-full aspect-square max-w-[240px] rounded-full border-4 border-slate-600 overflow-hidden bg-sky-400 mx-auto">

        <div
          className="absolute inset-0 w-full h-full origin-center transition-transform duration-75"
          style={{ transform: `rotate(${roll}deg)` }}
        >
          <div
            className="absolute top-1/2 left-[-50%] w-[200%] h-[200%] bg-amber-700 transition-transform duration-75"
            style={{ transform: `translateY(${pitch * PITCH_PX_PER_DEGREE}px)` }}
          >
            <div className="absolute top-0 w-full h-1 bg-white"></div>
          </div>
        </div>

        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
           <div className="w-12 h-1 bg-yellow-400 rounded"></div>
           <div className="w-1 h-3 bg-yellow-400 absolute rounded top-1/2 -mt-1.5"></div>
        </div>
      </div>

      <div className="flex justify-between w-full mt-4 px-3 bg-slate-900 py-2 rounded-lg font-mono text-cyan-400">
        <div className="text-center">
          <div className="text-[10px] text-slate-500">PITCH</div>
          <div className="text-base">{pitch.toFixed(1)}°</div>
        </div>
        <div className="text-center">
          <div className="text-[10px] text-slate-500">ROLL</div>
          <div className="text-base">{roll.toFixed(1)}°</div>
        </div>
        <div className="text-center">
          <div className="text-[10px] text-slate-500">ALT</div>
          <div className="text-base">{alt.toFixed(1)}m</div>
        </div>
      </div>
    </div>
  );
}
