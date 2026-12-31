import { randomUUID } from 'node:crypto';

import type { Runtime } from './runtime.js';
import { fingerprint } from './fingerprint.js';
import type { StorageAdapter } from './storage.js';
import type {
  ExecutionRecord,
  FlowRecord,
  Pipeline,
  Refs,
  RunRecord,
  TaskDefinition,
  TaskProgress,
  Values,
} from './types.js';

type AnyPipeline = Pipeline;
type Input<P extends AnyPipeline> = Values<P['inputs']>;
type Output<P extends AnyPipeline> = Values<P['outputs']>;
type Key<P extends AnyPipeline> = Extract<keyof Output<P>, string>;
type TypedExecution<T> = Omit<ExecutionRecord, 'output'> & { output: T };
export type PlanStatus =
  'current' | 'missing' | 'stale' | 'conditional' | 'forced' | 'blocked' | 'outside';
export type PlanWork = 'execute' | 'reuse' | 'conditional' | 'blocked' | 'outside';
export interface PlanItem {
  taskKey: string;
  name: string;
  status: PlanStatus;
  work: PlanWork;
  reason: string;
  waitingFor: string[];
}
export interface PlanOptions<P extends AnyPipeline = AnyPipeline> {
  /** Hypothetical input patch used only for this plan. */
  inputs?: Partial<Input<P>>;
  /** Task to force, using the same scope as regenerate. */
  from?: Key<P>;
  /** Include descendants of from, checking them incrementally. */
  cascade?: boolean;
  /** Restrict a read-only refresh plan to these task outputs. */
  only?: readonly Key<P>[];
}
export type StatusObserver = (run: RunRecord) => void;

// Internal hook for a runtime that has already admitted the complete run operation.
export const admittedRefresh = Symbol('admittedRefresh');

const id = (prefix: string) => `${prefix}_${randomUUID()}`;
const now = () => new Date().toISOString();

function planWork(status: PlanStatus): PlanWork {
  switch (status) {
    case 'current':
      return 'reuse';
    case 'missing':
    case 'stale':
    case 'forced':
      return 'execute';
    case 'conditional':
      return 'conditional';
    case 'blocked':
      return 'blocked';
    case 'outside':
      return 'outside';
  }
}

function validProgress(progress: TaskProgress) {
  if (
    !Number.isSafeInteger(progress.completed) ||
    !Number.isSafeInteger(progress.total) ||
    progress.completed < 0 ||
    progress.total <= 0 ||
    progress.completed > progress.total ||
    (progress.message !== undefined && typeof progress.message !== 'string')
  ) {
    throw new Error('Invalid task progress');
  }
}

function updateRunProgress(definition: AnyPipeline, run: RunRecord) {
  let completed = 0;
  let total = 0;

  for (const state of run.tasks) {
    if (state.status === 'outside') {
      continue;
    }

    const task = definition.tasks.find((candidate) => candidate.key === state.key);
    const taskTotal = state.progress?.total ?? task?.progressTotal ?? 1;
    const settled = state.status === 'completed' || state.status === 'cached';

    total += taskTotal;
    completed += state.progress?.completed ?? (settled ? taskTotal : 0);
  }

  run.progress = { completed, total };
}

function currentExecution(record: FlowRecord, key: string) {
  return record.executions.find((execution) => execution.id === record.current[key]);
}

function resolveTask(record: FlowRecord, task: TaskDefinition) {
  const values: Record<string, unknown> = {};
  const lineage: Record<string, string> = {};

  for (const [alias, dep] of Object.entries(task.deps)) {
    if (dep.kind === 'input') {
      if (!Object.hasOwn(record.inputs, dep.key)) {
        throw new Error(`Missing input: ${dep.key}`);
      }

      Object.defineProperty(values, alias, {
        value: dep.project(record.inputs[dep.key]),
        enumerable: true,
      });
    } else {
      const previous = currentExecution(record, dep.key);

      if (!previous) {
        throw new Error(`Missing dependency: ${dep.key}; refresh first`);
      }

      Object.defineProperty(values, alias, {
        value: dep.project(previous.output),
        enumerable: true,
      });
      Object.defineProperty(lineage, alias, { value: previous.id, enumerable: true });
    }
  }

  return { values, lineage, hash: fingerprint({ version: task.version, values }) };
}

function planRecord(
  definition: AnyPipeline,
  record: FlowRecord,
  options: { target?: string; cascade?: boolean; only?: readonly string[] } = {},
): PlanItem[] {
  const states = new Map<string, PlanStatus>();

  const plan = definition.tasks.map((task) => {
    const current = currentExecution(record, task.key);
    const waitingFor = Object.values(task.deps)
      .filter((dep) => dep.kind === 'task' && states.get(dep.key) !== 'current')
      .map((dep) => dep.key);

    let status: PlanStatus;
    let reason: string;

    if (!current) {
      status = 'missing';
      reason = 'No saved execution';
    } else if (waitingFor.length > 0) {
      status = 'conditional';
      reason = 'An upstream result may change';
    } else if (current.fingerprint !== resolveTask(record, task).hash) {
      status = 'stale';
      reason = 'Task version or dependency values changed';
    } else {
      status = 'current';
      reason = 'Saved fingerprint matches current dependencies';
    }

    states.set(task.key, status);
    return {
      taskKey: task.key,
      name: task.name,
      status,
      work: planWork(status),
      reason,
      waitingFor,
    };
  });

  if (!options.target && !options.only) {
    return plan;
  }

  const selected = new Set(options.only);

  for (const task of definition.tasks) {
    const isDescendant = Object.values(task.deps).some((dep) => selected.has(dep.key));

    if (task.key === options.target || (options.cascade && isDescendant)) {
      selected.add(task.key);
    }
  }

  return plan.map((item) => {
    if (!selected.has(item.taskKey)) {
      return {
        ...item,
        status: 'outside',
        work: 'outside',
        reason: 'Outside the selected regeneration scope',
        waitingFor: [],
      };
    }

    const task = definition.tasks.find((candidate) => candidate.key === item.taskKey);

    if (!task) {
      throw new Error(`Unknown task: ${item.taskKey}`);
    }

    const blockedBy = Object.values(task.deps)
      .filter(
        (dep) =>
          dep.kind === 'task' &&
          !selected.has(dep.key) &&
          plan.find((candidate) => candidate.taskKey === dep.key)?.status !== 'current',
      )
      .map((dep) => dep.key);

    if (blockedBy.length > 0) {
      return {
        ...item,
        status: 'blocked',
        work: 'blocked',
        reason: 'An upstream result is missing or stale',
        waitingFor: blockedBy,
      };
    }

    if (item.taskKey === options.target) {
      return {
        ...item,
        status: 'forced',
        work: 'execute',
        reason: 'Selected regeneration target always executes',
        waitingFor: [],
      };
    }

    const waitingFor = Object.values(task.deps)
      .filter((dep) => dep.kind === 'task' && selected.has(dep.key))
      .map((dep) => dep.key);

    if (waitingFor.length > 0) {
      return {
        ...item,
        status: 'conditional',
        work: 'conditional',
        reason: 'A selected upstream result may change',
        waitingFor,
      };
    }

    return item;
  });
}

function plannedRecord<P extends AnyPipeline>(
  definition: P,
  record: FlowRecord,
  inputs: Partial<Input<P>> | undefined,
) {
  if (!inputs) {
    return record;
  }

  const planned = structuredClone(record);

  for (const [key, value] of Object.entries(inputs)) {
    const ref = Object.hasOwn(definition.inputs, key) ? definition.inputs[key] : undefined;

    if (!ref) {
      throw new Error(`Unknown input: ${key}`);
    }

    fingerprint(value);
    planned.inputs[ref.key] = structuredClone(value);
  }

  return planned;
}

export class Flow<P extends AnyPipeline> {
  readonly pipelineId: P['id'];

  constructor(
    readonly id: string,
    private readonly definition: P,
    private readonly storage: StorageAdapter,
    private readonly runtime?: Runtime,
  ) {
    this.pipelineId = definition.id;
  }

  private async record() {
    const record = await this.storage.load(this.id);

    if (!record || record.pipelineId !== this.pipelineId) {
      throw new Error('Flow not found or pipeline mismatch');
    }

    return record;
  }

  private async save(record: FlowRecord) {
    const expected = record.revision;
    record.revision += 1;
    await this.storage.save(record, expected);
  }

  private taskKey(key: Key<P>): string {
    if (!Object.hasOwn(this.definition.outputs, key)) {
      throw new Error(`Unknown output: ${key}`);
    }

    const ref = this.definition.outputs[key];

    if (!ref) {
      throw new Error(`Unknown output: ${key}`);
    }

    return ref.key;
  }

  /** Latest saved value. It may be stale; use getFresh for a checked read. */
  async get<K extends Key<P>>(key: K): Promise<Output<P>[K] | undefined> {
    const record = await this.record();
    return currentExecution(record, this.taskKey(key))?.output as Output<P>[K] | undefined;
  }

  async getFresh<K extends Key<P>>(key: K): Promise<Output<P>[K] | undefined> {
    const record = await this.record();
    const taskKey = this.taskKey(key);
    const state = planRecord(this.definition, record).find((task) => task.taskKey === taskKey);

    if (state?.status !== 'current') {
      return undefined;
    }

    return currentExecution(record, taskKey)?.output as Output<P>[K] | undefined;
  }

  async getHistory<K extends Key<P>>(key: K): Promise<TypedExecution<Output<P>[K]>[]> {
    const record = await this.record();
    return record.executions.filter(
      (execution) => execution.taskKey === this.taskKey(key),
    ) as TypedExecution<Output<P>[K]>[];
  }

  async requireExecution<K extends Key<P>>(key: K): Promise<TypedExecution<Output<P>[K]>> {
    const record = await this.record();
    const execution = currentExecution(record, this.taskKey(key));

    if (!execution) {
      throw new Error(`Missing result: ${key}`);
    }

    return execution as TypedExecution<Output<P>[K]>;
  }

  /** Return the actual historical execution, not the latest result of its node. */
  async getExecution<K extends Key<P>>(
    key: K,
    executionId: string,
  ): Promise<TypedExecution<Output<P>[K]> | undefined> {
    const record = await this.record();
    const taskKey = this.taskKey(key);

    return record.executions.find(
      (execution) => execution.id === executionId && execution.taskKey === taskKey,
    ) as TypedExecution<Output<P>[K]> | undefined;
  }

  /** Latest persisted outputs, including potentially stale values. */
  async getResults(): Promise<Partial<Output<P>>> {
    const record = await this.record();

    return Object.fromEntries(
      Object.entries(this.definition.outputs).flatMap(([alias, ref]) => {
        const execution = currentExecution(record, ref.key);
        return execution ? [[alias, execution.output]] : [];
      }),
    ) as Partial<Output<P>>;
  }

  /** Require every exported result to exist and match current dependencies. */
  async requireResults(): Promise<Output<P>> {
    const record = await this.record();
    const plan = planRecord(this.definition, record);
    const entries = Object.entries(this.definition.outputs).map(([alias, ref]) => {
      const execution = currentExecution(record, ref.key);
      const state = plan.find((task) => task.taskKey === ref.key);

      if (!execution || state?.status !== 'current') {
        throw new Error(`Missing or stale result: ${alias}`);
      }

      return [alias, execution.output];
    });

    return Object.fromEntries(entries) as Output<P>;
  }

  /** Read-only plan. Hypothetical inputs never update the saved flow. */
  async plan(options: PlanOptions<P> = {}) {
    if (options.from !== undefined && options.only !== undefined) {
      throw new Error('Plan options from and only cannot be combined');
    }

    if (options.only !== undefined && options.cascade !== undefined) {
      throw new Error('Plan option cascade requires from');
    }

    if (options.only !== undefined && options.only.length === 0) {
      throw new Error('Plan option only must include at least one task');
    }

    const record = await this.record();
    const target = options.from === undefined ? undefined : this.taskKey(options.from);
    const only = options.only?.map((key) => this.taskKey(key));
    return planRecord(this.definition, plannedRecord(this.definition, record, options.inputs), {
      ...(target === undefined ? {} : { target }),
      ...(options.cascade === undefined ? {} : { cascade: options.cascade }),
      ...(only === undefined ? {} : { only }),
    });
  }

  async setInputs(inputs: Partial<Input<P>>) {
    const record = await this.record();

    if (record.runs.some((run) => run.status === 'running')) {
      throw new Error('Flow is running');
    }

    for (const [key, value] of Object.entries(inputs)) {
      const ref = Object.hasOwn(this.definition.inputs, key)
        ? this.definition.inputs[key]
        : undefined;

      if (!ref) {
        throw new Error(`Unknown input: ${key}`);
      }

      fingerprint(value);
      record.inputs[ref.key] = value;
    }

    await this.save(record);
  }

  async getStatus(runId?: string) {
    const record = await this.record();
    return runId ? record.runs.find((run) => run.id === runId) : record.runs.at(-1);
  }

  /** Observe future committed snapshots in this runtime; optionally restrict to one run. */
  onStatus(observer: StatusObserver, options: { runId?: string } = {}) {
    if (!this.runtime) {
      throw new Error('Status subscriptions require a runtime');
    }
    return this.runtime.onStatus((pipelineId, run) => {
      if (
        pipelineId === this.pipelineId &&
        run.flowId === this.id &&
        (options.runId === undefined || run.id === options.runId)
      ) {
        return observer(run);
      }
    });
  }

  /** Stream saved status then local updates until terminal state or abort. Slow readers coalesce updates. */
  async *watch(runId: string, options: { signal?: AbortSignal } = {}): AsyncGenerator<RunRecord> {
    if (options.signal?.aborted) {
      return;
    }
    if (!this.runtime) {
      throw new Error('Status subscriptions require a runtime');
    }

    let revision = -1;
    let pending: RunRecord | undefined;
    let wake: (() => void) | undefined;
    const accept = (run: RunRecord, nextRevision: number) => {
      if (nextRevision > revision) {
        revision = nextRevision;
        pending = run;
        wake?.();
      }
    };
    // Subscribe before reading; revisions prevent a delayed read from replacing a newer update.
    const unsubscribe = this.runtime.onStatus((pipelineId, run, nextRevision) => {
      if (pipelineId === this.pipelineId && run.flowId === this.id && run.id === runId) {
        accept(run, nextRevision);
      }
    });
    const abort = () => wake?.();
    options.signal?.addEventListener('abort', abort, { once: true });

    try {
      const record = await this.record();
      const initial = record.runs.find((run) => run.id === runId);
      if (!initial) {
        throw new Error('Run not found');
      }
      accept(initial, record.revision);

      while (!options.signal?.aborted) {
        if (!pending) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          continue;
        }
        const snapshot = pending;
        pending = undefined;
        yield snapshot;
        if (snapshot.status !== 'running') {
          return;
        }
      }
    } finally {
      unsubscribe();
      options.signal?.removeEventListener('abort', abort);
    }
  }

  [admittedRefresh](signal: AbortSignal, notify?: StatusObserver) {
    return this.execute(undefined, false, notify, signal);
  }

  async refresh(options: { onStatus?: StatusObserver } = {}) {
    return this.runExecution(undefined, false, options.onStatus);
  }

  async regenerate(key: Key<P>, options: { cascade?: boolean; onStatus?: StatusObserver } = {}) {
    return this.runExecution(this.taskKey(key), options.cascade ?? false, options.onStatus);
  }

  private runExecution(target: string | undefined, cascade: boolean, notify?: StatusObserver) {
    return this.runtime
      ? this.runtime.execute((signal) => this.execute(target, cascade, notify, signal))
      : this.execute(target, cascade, notify, new AbortController().signal);
  }

  private async execute(
    target: string | undefined,
    cascade: boolean,
    notify: StatusObserver | undefined,
    signal: AbortSignal,
  ): Promise<RunRecord> {
    const record = await this.record();

    if (record.runs.some((run) => run.status === 'running')) {
      throw new Error('Flow is running; interrupted runs need recovery');
    }

    const selected = new Set<string>();

    for (const task of this.definition.tasks) {
      const isDescendant = Object.values(task.deps).some((dep) => selected.has(dep.key));

      if (!target || task.key === target || (cascade && isDescendant)) {
        selected.add(task.key);
      }
    }

    // Never use a stale or missing ancestor silently during a partial regeneration.
    if (target) {
      const plan = planRecord(this.definition, record);

      for (const task of this.definition.tasks) {
        signal.throwIfAborted();
        if (!selected.has(task.key)) {
          continue;
        }

        for (const dep of Object.values(task.deps)) {
          if (dep.kind !== 'task' || selected.has(dep.key)) {
            continue;
          }

          if (plan.find((item) => item.taskKey === dep.key)?.status !== 'current') {
            throw new Error(`Dependency ${dep.key} is missing or stale; refresh first`);
          }
        }
      }
    }

    const run: RunRecord = {
      id: id('run'),
      flowId: this.id,
      status: 'running',
      startedAt: now(),
      progress: { completed: 0, total: 0 },
      tasks: this.definition.tasks.map((task) => ({
        key: task.key,
        name: task.name,
        status: selected.has(task.key) ? 'waiting' : 'outside',
        waitingFor: Object.values(task.deps)
          .filter((dep) => dep.kind === 'task' && selected.has(dep.key))
          .map((dep) => dep.key),
      })),
    };

    record.runs.push(run);

    const publish = async () => {
      // Remove dependencies that have settled before sending a status snapshot.
      const settled = new Set(
        run.tasks
          .filter((task) => task.status === 'completed' || task.status === 'cached')
          .map((task) => task.key),
      );

      for (const task of run.tasks) {
        task.waitingFor = task.waitingFor.filter((key) => !settled.has(key));
      }

      updateRunProgress(this.definition, run);

      await this.save(record);
      this.runtime?.publish(this.pipelineId, run, record.revision);

      try {
        void Promise.resolve(notify?.(structuredClone(run))).catch(() => undefined);
      } catch {
        // A synchronous observer failure must not interrupt execution.
      }
    };

    await publish();

    try {
      for (const task of this.definition.tasks) {
        signal.throwIfAborted();
        if (!selected.has(task.key)) {
          continue;
        }

        const state = run.tasks.find((item) => item.key === task.key);

        if (!state) {
          throw new Error(`Missing run state: ${task.key}`);
        }

        state.waitingFor = [];
        const { values, lineage, hash } = resolveTask(record, task);
        const previous = currentExecution(record, task.key);

        if (task.key !== target && previous?.fingerprint === hash) {
          state.status = 'cached';
          state.executionId = previous.id;
          await publish();
          continue;
        }

        const executionId = id('exec');
        state.status = 'running';
        state.startedAt = now();
        state.executionId = executionId;
        if (task.progressTotal !== undefined) {
          state.progress = { completed: 0, total: task.progressTotal };
        }
        await publish();

        signal.throwIfAborted();

        const setActivity = async (message: string) => {
          state.activity = message;
          await publish();
        };

        const reportProgress = async (progress: TaskProgress) => {
          validProgress(progress);
          state.progress = structuredClone(progress);
          await publish();
        };

        const progress = {
          async setTotal(total: number, message?: string) {
            if (state.progress) {
              throw new Error('Progress total is already set');
            }

            await reportProgress({
              completed: 0,
              total,
              ...(message === undefined ? {} : { message }),
            });
          },
          async increment(message?: string, amount = 1) {
            const current = state.progress;

            if (!current) {
              throw new Error('Progress total is not set');
            }

            if (!Number.isSafeInteger(amount) || amount <= 0) {
              throw new Error(`Invalid progress increment: ${amount}`);
            }

            await reportProgress({
              completed: current.completed + amount,
              total: current.total,
              ...(message === undefined
                ? current.message === undefined
                  ? {}
                  : { message: current.message }
                : { message }),
            });
          },
        };

        const output = await task.execute(structuredClone(values), {
          flowId: this.id,
          runId: run.id,
          executionId,
          signal,
          setActivity,
          progress,
          reportProgress,
          async step(name, fn) {
            await setActivity(name);
            return await fn();
          },
        });

        signal.throwIfAborted();
        const outputFingerprint = fingerprint(output);
        const execution: ExecutionRecord = {
          id: executionId,
          flowId: this.id,
          runId: run.id,
          taskKey: task.key,
          fingerprint: hash,
          outputFingerprint,
          output,
          dependencies: lineage,
          resolvedInputs: values,
          version: task.version,
          createdAt: now(),
        };

        record.executions.push(execution);
        record.current[task.key] = execution.id;
        state.status = 'completed';
        if (state.progress) {
          state.progress.completed = state.progress.total;
        }
        state.finishedAt = now();
        delete state.activity;
        await publish();
      }

      signal.throwIfAborted();
      run.status = 'completed';
      run.finishedAt = now();
      await publish();
      return structuredClone(run);
    } catch (error) {
      const state =
        run.tasks.find((task) => task.status === 'running') ??
        run.tasks.find((task) => task.status === 'waiting');

      if (state) {
        state.status = signal.aborted ? 'cancelled' : 'failed';
        state.finishedAt = now();
        state.error = error instanceof Error ? error.message : String(error);
      }

      for (const task of run.tasks) {
        if (task.status === 'waiting') {
          task.status = signal.aborted ? 'cancelled' : 'blocked';
        }
      }

      run.status = signal.aborted ? 'cancelled' : 'failed';
      run.finishedAt = now();
      await publish();
      throw error;
    }
  }
}

type Registry = Record<string, Pipeline<Refs, Refs, string>>;
type Loaded<R extends Registry> = { [K in keyof R]: Flow<R[K]> }[keyof R];

export function createEngine<const R extends Registry>(options: {
  storage: StorageAdapter;
  pipelines: R;
  runtime?: Runtime;
}) {
  const { storage } = options;
  const definitions = Object.values(options.pipelines);

  if (new Set(definitions.map((pipeline) => pipeline.id)).size !== definitions.length) {
    throw new Error('Duplicate pipeline ID');
  }

  async function findByExecution(executionId: string) {
    const record = (await storage.list()).find((flow) =>
      flow.executions.some((execution) => execution.id === executionId),
    );

    if (!record) {
      throw new Error('Execution not found');
    }

    return record;
  }

  async function findByRun(runId: string) {
    const record = (await storage.list()).find((flow) => flow.runs.some((run) => run.id === runId));

    if (!record) {
      throw new Error('Run not found');
    }

    return record;
  }

  function restore(record: FlowRecord): Loaded<R> {
    const definition = definitions.find((pipeline) => pipeline.id === record.pipelineId);

    if (!definition) {
      throw new Error('Pipeline is not registered');
    }

    // The runtime pipeline ID check restores the corresponding member of the registry union.
    return new Flow(record.id, definition, storage, options.runtime) as Loaded<R>;
  }

  function bind<P extends AnyPipeline>(definition: P) {
    async function load(flowId: string): Promise<Flow<P>> {
      const record = await storage.load(flowId);

      if (!record || record.pipelineId !== definition.id) {
        throw new Error('Flow not found or pipeline mismatch');
      }

      return new Flow(flowId, definition, storage, options.runtime);
    }

    return {
      load,
      async loadByExecution(executionId: string) {
        return load((await findByExecution(executionId)).id);
      },
      async loadByRun(runId: string) {
        return load((await findByRun(runId)).id);
      },
      async create(config: { inputs: Input<P>; key?: string }) {
        const inputs: Record<string, unknown> = {};

        for (const [alias, ref] of Object.entries(definition.inputs)) {
          const value = config.inputs[alias];
          fingerprint(value);
          inputs[ref.key] = value;
        }

        const record: FlowRecord = {
          id: id('flow'),
          pipelineId: definition.id,
          inputs,
          ...(config.key === undefined ? {} : { businessKey: config.key }),
          current: {},
          executions: [],
          runs: [],
          revision: 0,
        };

        await storage.save(record, null);
        return new Flow(record.id, definition, storage, options.runtime);
      },
    };
  }

  const pipelines = Object.fromEntries(
    Object.entries(options.pipelines).map(([key, definition]) => [key, bind(definition)]),
  ) as { [K in keyof R]: ReturnType<typeof bind<R[K]>> };

  return {
    pipelines,
    async loadByExecution(executionId: string): Promise<Loaded<R>> {
      return restore(await findByExecution(executionId));
    },
    async loadFlow(flowId: string): Promise<Loaded<R>> {
      const record = await storage.load(flowId);

      if (!record) {
        throw new Error('Flow not found');
      }

      return restore(record);
    },
    async loadByRun(runId: string): Promise<Loaded<R>> {
      return restore(await findByRun(runId));
    },
    async loadRun(runId: string) {
      const record = await findByRun(runId);
      const run = record.runs.find((item) => item.id === runId);

      if (!run) {
        throw new Error('Run not found');
      }

      return run;
    },
  };
}
