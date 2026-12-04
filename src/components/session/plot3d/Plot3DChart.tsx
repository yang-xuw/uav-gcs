import { Box, RotateCcw, Settings2, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PlotChartPanelProps } from '../PlotChartPanel';
import type { PlotChartConfig } from '../../../models/plot';
import type { SpatialPlotConfig } from '../../../models/spatialPlot';
import { resolveDefaultVehicleModel } from '../../../models/vehicleModels/registry';
import { registerSpatialPlayback } from '../../../services/spatialPlayback';
import AnchoredPopover from '../../ui/AnchoredPopover';
import { useChartResize } from '../plot/useChartResize';
import { attitudeKeys, defaultSpatialConfig, positionKeys } from './config';
import Plot3DSettings from './Plot3DSettings';
import SpatialTimeline from './SpatialTimeline';
import { SpatialScene } from './SpatialScene';
import { SpatialPlayback } from './SpatialPlayback';
import { useSpatialData } from './useSpatialData';
import { useSessionAnalysis } from '../analysis/useSessionAnalysis';
import { useActuationData } from './actuation/useActuationData';
import { actuationBindingKey, geometryMatchesTargets } from './actuation/config';
import ActuationReadout from './actuation/ActuationReadout';
import { desiredBindingKey, desiredReferenceKeys } from './desired/config';
import { useDesiredData } from './desired/useDesiredData';

const actionClass = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-slate-800 hover:text-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-emerald-500';

export default function Plot3DChart(props: PlotChartPanelProps) {
  const { config, messageOptions, timelineMode, onRemove } = props;
  const live = timelineMode === 'runtime-relative';
  const spatial = useMemo(() => config.spatial ?? defaultSpatialConfig(live), [config.spatial, live]);
  const geometryMatches = geometryMatchesTargets(spatial.actuation, messageOptions);
  const sceneConfig = useMemo(() => !geometryMatches && spatial.actuation
    ? { ...spatial, actuation: { ...spatial.actuation, model: 'generic' as const } } : spatial, [spatial, geometryMatches]);
  const height = Math.max(320, config.height);
  const latest = useRef({ props, spatial });
  const externalPositionChange = useRef(false);
  useLayoutEffect(() => {
    const previous = latest.current.spatial;
    // Local playback commits already updated latest. An external seek must also update the mounted clock.
    if (previous.timeSeconds !== spatial.timeSeconds || previous.followLive !== spatial.followLive) {
      externalPositionChange.current = true;
    }
    latest.current = { props, spatial };
  });
  const [localPlayback] = useState(() => new SpatialPlayback());
  const { analysis, linked } = useSessionAnalysis(props.sessionId);
  const playback = linked ? analysis.playback : localPlayback;
  const playbackRef = useRef(playback);
  const wasLinked = useRef(linked);
  useLayoutEffect(() => { playbackRef.current = playback; }, [playback]);
  const commit = useCallback((chartPatch: Partial<PlotChartConfig>, spatialPatch: Partial<SpatialPlotConfig> = {}) => {
    const current = latest.current;
    const { timeSeconds, speed, followLive } = playbackRef.current.getSnapshot();
    const spatial = { ...current.spatial, timeSeconds, speed, followLive, ...spatialPatch };
    const config = { ...current.props.config, ...chartPatch, spatial };
    // Camera and playback events can arrive before React commits the previous update.
    latest.current = { spatial, props: { ...current.props, config } };
    current.props.onConfigChange(config);
  }, []);
  const scene = useRef<SpatialScene | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const [rendererError, setRendererError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const settingsId = useId();
  const source = useSpatialData({ ...props, config: spatial, generation: props.generation ?? 0, sourceReady: props.sourceReady ?? true });
  const scope = JSON.stringify([props.sessionId, props.generation, props.clearEpoch, props.sessionStartedAtMs, timelineMode]);
  const actuation = useActuationData(spatial.actuation, props.sampleMap, scope, live ? props.sessionStartedAtMs : 0, props.sourceReady ?? true, !live);
  const desired = useDesiredData(spatial.desired, props.sampleMap, scope, live ? props.sessionStartedAtMs : 0, props.sourceReady ?? true, !live);
  const data = useMemo(() => {
    if (!source.data && !actuation && !desired) return null;
    const ranges = [source.data?.range, actuation?.range, desired?.range].filter(range => range != null);
    return {
      position: source.data?.position ?? null, attitude: source.data?.attitude ?? null,
      range: ranges.length ? { min: Math.min(...ranges.map(range => range.min)), max: Math.max(...ranges.map(range => range.max)) } : null,
      revision: source.data?.revision ?? scope, actuation, desired,
    };
  }, [source.data, actuation, desired, scope]);
  const hasDesired = Boolean(spatial.desired?.position || spatial.desired?.attitude);
  const desiredValidityMissing = [spatial.desired?.position, spatial.desired?.attitude].some(reference => {
    const validity = reference?.validity;
    return validity && [validity.mask, ...('frame' in validity ? [validity.frame] : [])].some(key => !messageOptions.some(message => message.fields.some(field => field.channelKey === key)));
  });
  const hasTargets = Boolean(spatial.actuation && [spatial.actuation.thrust, spatial.actuation.torque, spatial.actuation.motors, spatial.actuation.servos].some(reference => reference?.enabled));
  const hasGeometry = geometryMatches && spatial.actuation?.model === 'actuator' && Boolean(spatial.actuation.geometry);
  const sourceKey = JSON.stringify([props.sessionId, props.generation, props.clearEpoch, props.sessionStartedAtMs,
    timelineMode, positionKeys(spatial.position), attitudeKeys(spatial.attitude), spatial.attitude?.kind, actuationBindingKey(spatial.actuation), desiredBindingKey(spatial.desired)]);

  useEffect(() => {
    try {
      scene.current = new SpatialScene(canvas.current!, {
        error: setRendererError,
        camera: camera => commit({}, { camera }),
      }, labels.current!);
    } catch (error) {
      // Renderer initialization is an external capability check (WebGL may be unavailable).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRendererError(String(error));
    }
    const pauseHidden = () => { if (document.hidden) playbackRef.current.pause(); };
    document.addEventListener('visibilitychange', pauseHidden);
    return () => {
      commit({}); localPlayback.dispose();
      scene.current?.dispose(); scene.current = null;
      document.removeEventListener('visibilitychange', pauseHidden);
    };
  }, [localPlayback, commit]);

  useEffect(() => {
    localPlayback.setCallbacks(() => {}, () => commit({}));
    if (linked) localPlayback.pause();
    const render = () => {
      const state = playback.getSnapshot();
      const time = state.timeSeconds;
      const current = latest.current;
      const live = current.props.timelineMode === 'runtime-relative';
      if (time === null) return;
      if (current.spatial.actuation || current.spatial.desired) scene.current?.setTime(time, live,
        live && state.followLive ? Math.max(time, (Date.now() - current.props.sessionStartedAtMs) / 1000) : time);
      else scene.current?.setTime(time, live);
    };
    const unsubscribe = playback.subscribe(render);
    const timer = live ? setInterval(() => { if (playback.getSnapshot().followLive && (latest.current.spatial.actuation || latest.current.spatial.desired)) render(); }, 250) : null;
    render();
    return () => { unsubscribe(); if (timer) clearInterval(timer); };
  }, [linked, localPlayback, playback, commit, live]);

  useEffect(() => {
    scene.current?.setData(sceneConfig, data);
    const applyPosition = externalPositionChange.current;
    externalPositionChange.current = false;
    if (!linked) {
      localPlayback.sync(sourceKey, data?.range ?? null, spatial, live, applyPosition);
      if (wasLinked.current) {
        const shared = analysis.playback.getSnapshot();
        if (shared.timeSeconds !== null) localPlayback.seek(shared.timeSeconds);
        if (shared.followLive) localPlayback.follow();
        else localPlayback.commit();
      }
    }
    else {
      const time = playback.getSnapshot().timeSeconds;
      if (time !== null) scene.current?.setTime(time, live);
    }
    wasLinked.current = linked;
  }, [spatial, sceneConfig, data, sourceKey, playback, localPlayback, linked, live, analysis]);

  useEffect(() => {
    if (!settingsOpen) return;
    const outside = (event: PointerEvent | FocusEvent) => {
      const target = event.target as Node | null;
      if (!settingsButton.current?.contains(target) && !popover.current?.contains(target)) setSettingsOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); setSettingsOpen(false); settingsButton.current?.focus();
    };
    popover.current?.querySelector<HTMLElement>('select, button')?.focus();
    window.addEventListener('pointerdown', outside); window.addEventListener('focusin', outside); window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', outside); window.removeEventListener('focusin', outside); window.removeEventListener('keydown', escape);
    };
  }, [settingsOpen]);

  const resize = useChartResize(wrapper, scene, height, height => commit({ height }), 320);
  const changeSettings = (next: SpatialPlotConfig) => {
    const bindingKey = (value: SpatialPlotConfig) => JSON.stringify([positionKeys(value.position), attitudeKeys(value.attitude), value.attitude?.kind, actuationBindingKey(value.actuation), desiredBindingKey(value.desired)]);
    const { timeSeconds, speed, followLive } = playback.getSnapshot();
    commit({}, { ...next, speed, followLive, timeSeconds: bindingKey(next) === bindingKey(spatial) ? timeSeconds : null });
  };
  const error = source.error ?? rendererError;
  const playable = Boolean(data?.range) && !error && props.sourceReady !== false;
  useEffect(() => {
    if (linked || !playable) return;
    return registerSpatialPlayback(props.sessionId, props.generation ?? 0, config.id, spatial, localPlayback);
  }, [linked, playable, props.sessionId, props.generation, config.id, spatial, localPlayback]);
  const incomplete = [spatial.position && positionKeys(spatial.position).some(key => !key) ? 'X / Y / Z' : '',
    spatial.attitude && attitudeKeys(spatial.attitude).some(key => !key) ? (spatial.attitude.kind === 'euler' ? 'Roll / Pitch / Yaw' : 'W / X / Y / Z') : '',
    spatial.desired?.position && !desiredReferenceKeys(spatial.desired.position).length ? 'Desired X / Y / Z' : '',
    spatial.desired?.attitude && !desiredReferenceKeys(spatial.desired.attitude).length ? 'Desired attitude' : ''].filter(Boolean);
  const emptyMessage = incomplete.length ? `Select ${incomplete.join(' and ')} fields in Chart settings.`
    : hasTargets || hasDesired ? 'Select target messages and fields in Chart settings, or wait for target data.'
      : source.configured ? 'No matching frames yet. Components must belong to the same message timestamp.'
      : 'Choose a position reference, an attitude reference, or both.';
  const name = (messageName: string) => messageOptions.find(message => message.messageName === messageName)?.displayName ?? messageName;

  return <div data-plot-chart-id={config.id} tabIndex={-1} className="border-b border-slate-800 outline-none">
    <div className="flex min-h-10 items-center gap-2 border-b border-slate-800 bg-slate-900 px-2 py-1.5 text-xs">
      <span className="flex shrink-0 items-center gap-1.5 font-medium text-slate-200"><Box size={15} />{config.title || '3D'}</span>
      <div className="flex min-w-0 flex-1 flex-wrap gap-x-3 gap-y-1 text-slate-400">
        {spatial.position && <span className="truncate" title={name(spatial.position.messageName)}>Position: <span className="text-slate-200">{name(spatial.position.messageName)}</span></span>}
        {spatial.attitude && <span className="truncate" title={name(spatial.attitude.messageName)}>Attitude: <span className="text-slate-200">{name(spatial.attitude.messageName)}</span></span>}
        {(hasTargets || hasGeometry) && <span className="truncate">Model: <span className="text-slate-200">{hasGeometry ? spatial.actuation?.geometry?.label : resolveDefaultVehicleModel(spatial.actuation?.defaultModelId).name}</span></span>}
        {hasDesired && <span className="flex items-center gap-1.5 text-amber-400" title={[spatial.desired?.position?.messageName, spatial.desired?.attitude?.messageName].filter(value => value !== undefined).map(name).join(' · ')}>
          <span className="w-4 border-t border-dashed border-amber-400" />Desired pose</span>}
      </div>
      <button type="button" className={actionClass} aria-label="Reset 3D view" title="Reset view" onClick={() => scene.current?.resetView()}><RotateCcw size={15} /></button>
      <button ref={settingsButton} type="button" className={`${actionClass} ${settingsOpen ? 'bg-slate-800 text-slate-100' : ''}`}
        aria-label="Chart settings" aria-expanded={settingsOpen} aria-controls={settingsId} aria-haspopup="dialog" title="Chart settings"
        onClick={() => setSettingsOpen(value => !value)}><Settings2 size={15} /></button>
      <button type="button" className={`${actionClass} hover:text-red-400`} aria-label="Remove chart" title="Remove chart" onClick={onRemove}><Trash2 size={15} /></button>
    </div>
    <AnchoredPopover open={settingsOpen} anchorRef={settingsButton} ref={popover}
      width={380} maxHeight={580} className="rounded-lg border border-slate-700 bg-slate-950 shadow-xl shadow-black/30">
      <div id={settingsId} role="dialog" aria-label="Chart settings">
        <Plot3DSettings sessionId={props.sessionId} config={spatial} messages={messageOptions} onChange={changeSettings}
          onDimensionChange={dimension => commit({ dimension })} />
      </div>
    </AnchoredPopover>
    <div ref={wrapper} className="relative overflow-hidden bg-slate-950" style={{ height }}>
      <canvas ref={canvas} className="block h-full w-full touch-none" aria-label="3D trajectory and attitude" />
      <div ref={labels} className="pointer-events-none absolute inset-0 overflow-hidden" />
      {(error || !data?.range && !hasGeometry) && <div className="absolute inset-0 flex items-center justify-center bg-slate-950/80 px-6 text-center">
        <div className="max-w-lg space-y-3 text-sm text-slate-400">
          {error ? <p role="alert" className="text-red-400">{error}</p>

              : <><p>{props.sourceReady === false ? 'Waiting for the log to finish loading…' : emptyMessage}</p><button type="button" className="text-emerald-400 hover:underline" onClick={() => setSettingsOpen(true)}>Configure 3D references</button></>}
        </div>
      </div>}
      <div onMouseDown={resize} title="Resize chart" className="absolute bottom-0 left-0 right-0 z-10 h-1 cursor-row-resize hover:bg-emerald-500/40" />
    </div>
    {incomplete.length > 0 && data?.range && <p className="bg-slate-900 px-3 py-1 text-2xs text-amber-500">{emptyMessage}</p>}
    {(hasTargets || hasGeometry) && spatial.position && !spatial.attitude && <p role="status" className="bg-slate-900 px-3 py-1 text-2xs text-amber-400">{hasGeometry
      ? 'Model shown at neutral attitude. Select an attitude reference to orient the model and target arrows.'
      : 'An attitude reference is required to orient the model and target arrows.'}</p>}
    {!geometryMatches && <p className="bg-slate-900 px-3 py-1 text-2xs text-amber-400">The model belongs to another device. Using the generic model.</p>}
    {desiredValidityMissing && <p role="status" className="bg-slate-900 px-3 py-1 text-2xs text-amber-400">Desired pose validity fields are unavailable. Reconnect or reopen the original log to collect them.</p>}
    {hasTargets && sceneConfig.actuation && <ActuationReadout config={sceneConfig.actuation} data={actuation} playback={playback} live={live} startedAt={props.sessionStartedAtMs} />}
    <SpatialTimeline playback={playback} data={data} config={spatial} live={live} linked={linked} startedAt={props.sessionStartedAtMs} disabled={Boolean(error) || props.sourceReady === false} />
  </div>;
}
