import { DerivedDataRunner } from '../../components/session/analysis/DerivedDataRunner';
import type { ChannelSampleMap } from '../../data/ChannelSampleBuffer';
import type { DerivedChannel } from '../../models/plot';
import type { ApplicationTarget } from './applicationArguments';
import { waitForState } from './jobs';

export const MAX_ANALYSIS_SAMPLES = 500_000;

export async function calculateDerivedSamples(
  target: ApplicationTarget, definitions: DerivedChannel[], raw: ChannelSampleMap, signal: AbortSignal,
): Promise<ChannelSampleMap> {
  if (!definitions.length) return raw;
  signal.throwIfAborted();
  const size = (key: string) => Object.hasOwn(raw, key) ? raw[key].length : 0;
  const keys = new Set(definitions.flatMap(definition => definition.inputs.map(input => input.channelKey)));
  const inputCount = Array.from(keys).reduce((total, key) => total + size(key), 0);
  const outputCount = definitions.reduce((total, definition) => total + size(definition.inputs[0].channelKey), 0);
  if (inputCount + outputCount > MAX_ANALYSIS_SAMPLES) throw new Error('The calculated curves exceed the analysis sample budget.');
  const runner = new DerivedDataRunner(target.sessionId, `automation-${target.generation}`);
  try {
    runner.update({ definitions, samples: raw });
    const result = await waitForState({ getState: runner.getSnapshot,
      subscribe: listener => runner.subscribe(() => {
        const output = runner.getSnapshot();
        listener(output, output);
      }) }, output => output.busy ? undefined : output, signal, 60_000);
    const errors = Object.values(result.errors);
    if (errors.length) throw new Error(errors[0]);
    return { ...raw, ...result.samples };
  } finally {
    runner.stop();
  }
}
