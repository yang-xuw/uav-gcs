import type { ControlMetric } from '../../../../../models/mavlink/telemetry';
import { lazy, Suspense, useCallback, useMemo } from 'react';
import type { PlotChartConfig, PlotFieldOption } from '../../../../../models/plot';
import { DEFAULT_TUNING_RESPONSES, EMPTY_TUNING_TELEMETRY, type TuningAxis, } from '../../../../../models/mavlink/hammer/tuningTelemetry';
import { attitudeFeedback, responseSeriesTimeout, tuningChannelKey, type TuningSource } from '../../../../../services/mavlink/hammer/tuning/telemetry';
import { useSessionStore } from '../../../../../store/useSessionStore';
import { defaultConfig } from '../../../plot/flightOverviewPreset';

import '../../common/responses/ResponseChart.css';

const ResponseChart = lazy(() => import('../../common/responses/ResponseChart'));
const METRICS = { attitude: { title: 'Attitude', unit: '°', target: 'ATTITUDE_TARGET' }, rate: { title: 'Angular rate', unit: '°/s', target: 'ATTITUDE_TARGET' },
  position: { title: 'Position', unit: 'm', target: 'POSITION_TARGET_LOCAL_NED' }, velocity: { title: 'Velocity', unit: 'm/s', target: 'POSITION_TARGET_LOCAL_NED' } };
const AXES = { attitude: ['Roll', 'Pitch', 'Yaw'], position: ['North', 'East', 'Down'] };
interface Props { sessionId: string; target: string; source: TuningSource; mode: 'attitude' | 'position'; live: boolean; now: number; generation: number }

function Response({ sessionId, target, source, axis, metric, live, now, generation }: Omit<Props, 'mode'> & { axis: TuningAxis; metric: ControlMetric }) {
  const telemetry = useSessionStore(state => state.tuningTelemetryBySession[sessionId] ?? EMPTY_TUNING_TELEMETRY);
  const chartId = `${metric}:${axis}`;
  const stored = useSessionStore(state => state.tuningConfigurationBySession[sessionId]?.targets[target]?.responses?.charts[chartId]);
  const connectedAt = useSessionStore(state => state.sessionStartedAtMsById[sessionId] ?? 0);
  const startedAt = connectedAt || telemetry.startedAtMs || 0;
  const clearEpoch = useSessionStore(state => state.plotUiBySession[sessionId]?.clearEpoch ?? 0);
  const settings = METRICS[metric], angular = metric === 'attitude' || metric === 'rate';
  const storedMatches = stored?.generation === generation && stored.originMs === startedAt && stored.clearEpoch === clearEpoch;
  const pinned = storedMatches && stored.config.paused
    ? (['ATTITUDE', 'ATTITUDE_QUATERNION'] as const).find(name => stored.config.selectedChannelKeys[1] === tuningChannelKey(source, name, metric, axis)) : undefined;
  const feedback = angular ? pinned ?? attitudeFeedback(telemetry, source, metric, axis) : 'LOCAL_POSITION_NED';
  const targetKey = tuningChannelKey(source, settings.target, metric, axis), measuredKey = tuningChannelKey(source, feedback, metric, axis);
  const fields = useMemo<PlotFieldOption[]>(() => [
    { channelKey: targetKey, fieldKey: `${settings.target} · ${metric}`, displayName: 'Target', unit: settings.unit },
    { channelKey: measuredKey, fieldKey: `${feedback} · ${metric}`, displayName: 'Measured', unit: settings.unit },
  ], [targetKey, measuredKey, settings, feedback, metric]);
  const initial = useMemo(() => ({ ...defaultConfig(false, chartId), height: 192, decimalPlaces: 2 }), [chartId]);
  const config = useMemo(() => {
    const current = storedMatches ? stored.config : initial;
    return { ...current, dragMode: 'pan' as const, selectedChannelKeys: fields.map(field => field.channelKey), paused: current.paused || !live };
  }, [stored, storedMatches, initial, fields, live]);
  const persist = useCallback((config: PlotChartConfig) => useSessionStore.getState().updateTuningResponses(sessionId, target,
    current => ({ ...current, charts: { ...current.charts, [chartId]: { generation, originMs: startedAt, clearEpoch, config } } })), [sessionId, target, chartId, generation, startedAt, clearEpoch]);
  const frame = metric === 'attitude' ? 'FLU / NWU' : angular ? 'Body FLU' : 'Local NED';
  const hasData = fields.some(field => Boolean(telemetry.samples[field.channelKey]?.length));
  if (!hasData) return <section className="mavlink-response-chart px-4 py-4" aria-label={`${settings.title} response chart`}>
    <div className="flex gap-2 text-xs"><span className="font-medium">{settings.title}</span><span className="text-slate-500">{settings.unit} · {frame}</span></div>
    <div className="flex min-h-40 flex-col justify-center gap-2 text-2xs text-slate-500"><p>Waiting for {settings.target}</p><p>Feedback: {angular ? 'ATTITUDE or ATTITUDE_QUATERNION' : 'LOCAL_POSITION_NED'}</p></div>
  </section>;
  return <Suspense fallback={<div className="mavlink-response-chart p-4 text-2xs text-slate-500">Loading response plot…</div>}>
    <ResponseChart sessionId={sessionId} title={settings.title} unit={settings.unit} frame={frame} fields={fields} sampleMap={telemetry.samples}
      config={config} onConfigChange={persist} startedAt={startedAt} clearEpoch={clearEpoch} live={live} now={now} timeouts={fields.map(field => responseSeriesTimeout(telemetry, field.channelKey))} />
  </Suspense>;
}
export default function TuningResponses(props: Props) {
  const preferences = useSessionStore(state => state.tuningConfigurationBySession[props.sessionId]?.targets[props.target]?.responses ?? DEFAULT_TUNING_RESPONSES);
  const axisKey = props.mode === 'attitude' ? 'attitudeAxis' : 'positionAxis', axis = preferences[axisKey];
  const metrics: ControlMetric[] = props.mode === 'attitude' ? ['attitude', 'rate'] : ['position', 'velocity'];
  return <aside className="tuning-responses" aria-label="Control response plots">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-slate-400">Response</span>
      <nav className="tuning-segments" aria-label="Response axis">{AXES[props.mode].map((label, index) => <button key={label} type="button" aria-pressed={axis === index}
        onClick={() => useSessionStore.getState().updateTuningResponses(props.sessionId, props.target, current => ({ ...current, [axisKey]: index as TuningAxis }))}>{label}</button>)}</nav>
    </div>
    {metrics.map(metric => <Response key={`${metric}:${axis}:${props.generation}`} {...props} axis={axis} metric={metric} />)}
  </aside>;
}
