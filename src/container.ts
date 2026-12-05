import { BoundPipeline, type RunnablePipeline } from './fluent.js';
import { Runtime, type StopOptions } from './runtime.js';
import { memoryStorage, type StorageAdapter } from './storage.js';
import type { Refs, FlowRecord, RunRecord } from './types.js';
import type { Input } from './fluent.js';

type PipelineLike = { readonly id: string; readonly definition: unknown };
type Bound<T> =
  T extends RunnablePipeline<infer P, infer I, infer O, infer R>
    ? BoundPipeline<P, I, O, R>
    : never;
type Registry = Record<string, PipelineLike>;

/** Group pipelines under an isolated lifecycle and shared storage. */
export function createContainer<const R extends Registry>(options: {
  pipelines: R & { [K in keyof R]: Bound<R[K]> extends never ? never : R[K] };
  storage?: StorageAdapter;
  /** Set false on followers that must not execute until elected. */
  autoStart?: boolean;
}) {
  const runtime = new Runtime(options.storage ?? memoryStorage(), options.autoStart ?? true);
  const entries = Object.entries(options.pipelines);
  if (new Set(entries.map(([, pipeline]) => pipeline.id)).size !== entries.length) {
    throw new Error('Duplicate pipeline ID');
  }
  const pipelines = Object.fromEntries(
    entries.map(([key, pipeline]) => [
      key,
      // The registry constraint checks each concrete pipeline before this erased boundary.
      new BoundPipeline(
        pipeline as unknown as RunnablePipeline<
          string,
          Record<string, Input<unknown, boolean>>,
          Refs,
          unknown
        >,
        runtime,
      ),
    ]),
  ) as { [K in keyof R]: Bound<R[K]> };
  type Loaded = Awaited<ReturnType<Bound<R[keyof R]>['load']>>;

  async function restore(record: FlowRecord | undefined): Promise<Loaded> {
    const entry = entries.find(([, pipeline]) => pipeline.id === record?.pipelineId);
    if (!record || !entry) {
      throw new Error('Flow not found or pipeline not registered');
    }
    // The persisted pipeline ID selects the correct registry member.
    return (await pipelines[entry[0] as keyof R].load(record.id)) as Loaded;
  }

  return {
    pipelines,
    onStatus: (observer: (event: { pipelineId: string; run: RunRecord }) => void) =>
      runtime.onStatus((pipelineId, run) => observer({ pipelineId, run })),
    loadFlow: async (id: string) => restore(await runtime.storage.load(id)),
    loadByExecution: async (id: string) =>
      restore(
        (await runtime.storage.list()).find((record) =>
          record.executions.some((execution) => execution.id === id),
        ),
      ),
    loadByRun: async (id: string) =>
      restore(
        (await runtime.storage.list()).find((record) => record.runs.some((run) => run.id === id)),
      ),
    get status() {
      return runtime.status;
    },
    start: () => runtime.start(),
    pause: () => runtime.pause(),
    resume: () => runtime.start(),
    stop: (options?: StopOptions) => runtime.stop(options),
    dispose: () => runtime.dispose(),
    getActiveRuns: async () =>
      (await runtime.storage.list())
        .filter((record) => entries.some(([, pipeline]) => pipeline.id === record.pipelineId))
        .flatMap((record) => record.runs.filter((run) => run.status === 'running')),
  };
}
