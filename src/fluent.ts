import { admittedRefresh, createEngine, type Flow } from './engine.js';
import { fingerprint } from './fingerprint.js';
import { Runtime, type StopOptions } from './runtime.js';
import { memoryStorage, type StorageAdapter } from './storage.js';
import type {
  Context,
  Pipeline,
  Ref,
  Refs,
  RunHandle,
  RunRecord,
  TaskDefinition,
  Values,
} from './types.js';

export interface Input<T, Optional extends boolean = false> {
  readonly optional: Optional;
  readonly defaultValue?: T;
  readonly __type?: T;
}

/** Declare a required input without a fake default, or infer from a real default. */
export function input<T>(): Input<T>;
export function input<T>(defaultValue: T): Input<T, true>;
export function input<T>(...args: [] | [T]): Input<T, boolean> {
  if (args.length === 0) {
    return Object.freeze({ optional: false });
  }
  fingerprint(args[0]);
  return Object.freeze({ optional: true, defaultValue: structuredClone(args[0]) });
}

type Inputs = Record<string, Input<unknown, boolean>>;
type InputValue<T> = T extends Input<infer V, boolean> ? V : never;
type InputRefs<I extends Inputs> = { [K in keyof I]: Ref<InputValue<I[K]>> };
type RequiredKeys<I extends Inputs> = {
  [K in keyof I]: I[K]['optional'] extends true ? never : K;
}[keyof I];
export type InputValues<I extends Inputs> = keyof I extends never
  ? Record<string, never>
  : {
      [K in RequiredKeys<I>]: InputValue<I[K]>;
    } & { [K in Exclude<keyof I, RequiredKeys<I>>]?: InputValue<I[K]> };
type RunOptions = { key?: string; onStatus?: (status: RunRecord) => void };
type Args<I extends Inputs> =
  RequiredKeys<I> extends never
    ? [inputs?: InputValues<I>, options?: RunOptions]
    : [inputs: InputValues<I>, options?: RunOptions];
type Name<R> = Extract<keyof R, string>;
type Add<R, K extends string, T> = R & Record<K, Ref<Awaited<T>>>;
type Definition<I extends Inputs, O extends Refs, P extends string> = Pipeline<InputRefs<I>, O, P>;
type Mapper<O extends Refs, Result> = (results: Values<O>) => Result;
type TaskOptions = { name?: string; version?: string; progress?: { total: number } };

function makeRef<T>(
  key: string,
  kind: Ref['kind'],
  project = (value: unknown): unknown => value,
): Ref<T> {
  return Object.freeze({
    key,
    kind,
    project,
    select<U>(selector: (value: T) => U) {
      const selected = makeRef<U>(key, kind, (value) => selector(project(value) as T));
      owners.set(selected, owners.get(this) ?? this);
      return selected;
    },
  });
}

const owners = new WeakMap<object, object>();

function validKey(key: string) {
  if (!key || ['__proto__', 'constructor', 'prototype'].includes(key)) {
    throw new Error(`Invalid node key: ${key}`);
  }
}

/** A reusable, immutable definition with a lazily initialized standalone runtime. */
export class Builder<P extends string, I extends Inputs, O extends Refs = Record<never, never>> {
  constructor(
    private readonly id: P,
    private readonly inputs: I,
    private readonly inputRefs: InputRefs<I>,
    private readonly outputs: O,
    private readonly tasks: readonly TaskDefinition[],
    private readonly storage?: StorageAdapter,
  ) {}

  /** Add a task using the keys of previously defined inputs or tasks. */
  task<const K extends string, const D extends readonly Name<InputRefs<I> & O>[], R>(
    key: K extends keyof (I & O) ? never : K,
    config: {
      dependencies: D;
      execute: (deps: Values<Pick<InputRefs<I> & O, D[number]>>, ctx: Context) => R;
    } & TaskOptions,
  ): Builder<P, I, Add<O, K, R>>;
  /** Add projected or aliased dependencies using typed references. */
  task<const K extends string, const D extends Refs, R>(
    key: K extends keyof (I & O) ? never : K,
    config: {
      dependencies: (refs: InputRefs<I> & O) => D;
      execute: (deps: Values<D>, ctx: Context) => R;
    } & TaskOptions,
  ): Builder<P, I, Add<O, K, R>>;
  /** Add a root task with no dependencies. */
  task<const K extends string, R>(
    key: K extends keyof (I & O) ? never : K,
    config: {
      dependencies?: never;
      execute: (deps: Record<never, never>, ctx: Context) => R;
    } & TaskOptions,
  ): Builder<P, I, Add<O, K, R>>;
  task<K extends string, R>(
    key: K,
    config: {
      dependencies?: readonly string[] | ((refs: InputRefs<I> & O) => Refs);
      execute: (deps: never, ctx: Context) => R;
    } & TaskOptions,
  ): Builder<P, I, Add<O, K, R>> {
    validKey(key);
    const refs = { ...this.inputRefs, ...this.outputs };
    if (Object.hasOwn(refs, key)) {
      throw new Error(`Duplicate node: ${key}`);
    }

    const dependencies =
      typeof config.dependencies === 'function'
        ? config.dependencies(refs)
        : Object.fromEntries(
            (config.dependencies ?? []).map((name) => {
              if (!Object.hasOwn(refs, name)) {
                throw new Error(`Unknown dependency: ${name}`);
              }
              const ref = refs[name];
              if (!ref) {
                throw new Error(`Unknown dependency: ${name}`);
              }
              return [name, ref];
            }),
          );

    for (const dep of Object.values(dependencies)) {
      const root = Object.hasOwn(refs, dep.key) ? refs[dep.key] : undefined;
      if (!root || (owners.get(dep) ?? dep) !== root) {
        throw new Error(`Foreign dependency: ${dep.key}`);
      }
    }

    const execute = config.execute;
    const progressTotal = config.progress?.total;
    if (
      progressTotal !== undefined &&
      (!Number.isSafeInteger(progressTotal) || progressTotal <= 0)
    ) {
      throw new Error(`Invalid progress total: ${progressTotal}`);
    }
    const task: TaskDefinition = Object.freeze({
      key,
      name: config.name ?? key,
      version: config.version ?? '1',
      ...(progressTotal === undefined ? {} : { progressTotal }),
      deps: Object.freeze({ ...dependencies }),
      execute: (values: Record<string, unknown>, ctx: Context) => execute(values as never, ctx),
    });

    return new Builder(
      this.id,
      this.inputs,
      this.inputRefs,
      {
        ...this.outputs,
        [key]: makeRef<Awaited<R>>(key, 'task'),
      } as Add<O, K, R>,
      [...this.tasks, task],
      this.storage,
    );
  }

  /** Map fresh task results to a custom synchronous output. */
  output<R>(map: Mapper<O, R> & (R extends PromiseLike<unknown> ? never : unknown)) {
    return { build: () => this.finish(map) };
  }

  /** Return all task results when no custom output mapper is specified. */
  build() {
    return this.finish((results) => results);
  }

  private finish<R>(map: Mapper<O, R>): RunnablePipeline<P, I, O, R> {
    const definition: Definition<I, O, P> = Object.freeze({
      id: this.id,
      inputs: Object.freeze({ ...this.inputRefs }),
      outputs: Object.freeze({ ...this.outputs }),
      tasks: Object.freeze([...this.tasks]),
    });
    return new RunnablePipeline(definition, this.inputs, map, this.storage);
  }
}

/** Begin a typed pipeline. Inputs are optional for root-task-only definitions. */
export function definePipeline<
  const P extends string,
  const I extends Inputs = Record<never, never>,
>(id: P, options: { inputs?: I; storage?: StorageAdapter } = {}): Builder<P, I> {
  validKey(id);
  const inputs = Object.freeze({ ...options.inputs }) as I;
  const refs = Object.fromEntries(
    Object.keys(inputs).map((key) => {
      validKey(key);
      return [key, makeRef(key, 'input')];
    }),
  ) as InputRefs<I>;
  return new Builder(id, inputs, refs, {}, [], options.storage);
}

/** A built pipeline can run alone or be independently bound to a container. */
export class RunnablePipeline<P extends string, I extends Inputs, O extends Refs, R> {
  private standalone?: BoundPipeline<P, I, O, R>;
  private runtime?: Runtime;

  constructor(
    readonly definition: Definition<I, O, P>,
    readonly inputs: I,
    readonly map: Mapper<O, R>,
    private readonly storage?: StorageAdapter,
  ) {}

  get id(): P {
    return this.definition.id;
  }

  private binding() {
    if (!this.standalone) {
      this.runtime = new Runtime(this.storage ?? memoryStorage());
      this.standalone = new BoundPipeline(this, this.runtime);
    }
    return this.standalone;
  }

  /** Execute and return the inferred final output. */
  run(...args: Args<I>) {
    return this.binding().run(...args);
  }

  /** Execute and return the final result, persistent IDs and task counts. */
  runDetailed(...args: Args<I>) {
    return this.binding().runDetailed(...args);
  }

  /** Return a handle after the initial run status is saved; execution continues locally. */
  startRun(...args: Args<I>) {
    return this.binding().startRun(...args);
  }

  /** Persist a flow without executing its tasks. */
  create(...args: Args<I>) {
    return this.binding().create(...args);
  }

  /** Restore the current flow by its ID. */
  load(id: string) {
    return this.binding().load(id);
  }

  /** Observe committed task and run state changes; returns unsubscribe. */
  onStatus(observer: (run: RunRecord) => void) {
    return this.binding().onStatus(observer);
  }

  /** Load the flow associated with a business key. */
  loadByKey(key: string) {
    return this.binding().loadByKey(key);
  }

  /** Find the owning flow of a historical task execution. */
  loadByExecution(id: string) {
    return this.binding().loadByExecution(id);
  }

  /** Find the owning flow of a historical run. */
  loadByRun(id: string) {
    return this.binding().loadByRun(id);
  }

  /** Start or restart standalone execution admission. */
  start() {
    this.binding();
    this.runtime?.start();
  }

  /** Stop admitting execution and wait for admitted work to settle. */
  async stop(options?: StopOptions) {
    this.binding();
    await this.runtime?.stop(options);
  }

  /** Permanently stop standalone execution and release local subscriptions. */
  async dispose() {
    this.binding();
    await this.runtime?.dispose();
  }
}

export type ManagedFlow<D extends Pipeline, R> = Flow<D> & {
  /** Map complete fresh task results to the pipeline output, or reject if stale. */
  getOutput(): Promise<R>;
};

export class BoundPipeline<P extends string, I extends Inputs, O extends Refs, R> {
  private readonly engine;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly pipeline: RunnablePipeline<P, I, O, R>,
    private readonly runtime: Runtime,
  ) {
    this.engine = createEngine({
      storage: runtime.storage,
      pipelines: { pipeline: pipeline.definition },
      runtime,
    });
  }

  private normalize(raw: InputValues<I> | undefined): Values<InputRefs<I>> {
    const supplied = raw ?? {};
    if (typeof supplied !== 'object' || Array.isArray(supplied)) {
      throw new Error('Inputs must be an object');
    }
    for (const key of Object.keys(supplied)) {
      if (!Object.hasOwn(this.pipeline.inputs, key)) {
        throw new Error(`Unknown input: ${key}`);
      }
    }
    const values = Object.fromEntries(
      Object.entries(this.pipeline.inputs).map(([key, spec]) => {
        const value = Object.hasOwn(supplied, key)
          ? supplied[key as keyof typeof supplied]
          : spec.defaultValue;
        if (!Object.hasOwn(supplied, key) && !spec.optional) {
          throw new Error(`Missing input: ${key}`);
        }
        fingerprint(value);
        return [key, structuredClone(value)];
      }),
    );
    return values as Values<InputRefs<I>>;
  }

  private wrap(flow: Flow<Definition<I, O, P>>): ManagedFlow<Definition<I, O, P>, R> {
    return Object.assign(flow, {
      getOutput: async () => {
        const result = this.pipeline.map(await flow.requireResults());
        fingerprint(result);
        return result;
      },
    });
  }

  /** Observe committed status changes for this pipeline in the current runtime. */
  onStatus(observer: (run: RunRecord) => void) {
    return this.runtime.onStatus((id, run) => {
      if (id === this.pipeline.id) {
        return observer(run);
      }
    });
  }

  /** Restore a flow by ID, rejecting a pipeline mismatch. */
  async load(id: string) {
    return this.wrap(await this.engine.pipelines.pipeline.load(id));
  }

  /** Resolve an execution ID to its current owning flow. */
  async loadByExecution(id: string) {
    return this.wrap(await this.engine.pipelines.pipeline.loadByExecution(id));
  }

  /** Resolve a run ID to its current owning flow. */
  async loadByRun(id: string) {
    return this.wrap(await this.engine.pipelines.pipeline.loadByRun(id));
  }

  /** Resolve a business key within this pipeline. */
  async loadByKey(key: string) {
    const record = await this.findKey(key);
    if (!record) {
      throw new Error(`Flow key not found: ${key}`);
    }
    return this.load(record.id);
  }

  private async findKey(key: string) {
    return (await this.runtime.storage.list()).find(
      (record) => record.pipelineId === this.pipeline.id && record.businessKey === key,
    );
  }

  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const operation = this.tail.then(fn);
    this.tail = operation.catch(() => undefined);
    return operation;
  }

  /** Create a fresh flow without executing tasks. A supplied key must be unused. */
  create(...[raw, options]: Args<I>) {
    return this.serialized(async () => {
      if (options?.key !== undefined && (await this.findKey(options.key))) {
        throw new Error('Flow key already exists');
      }
      return this.wrap(
        await this.engine.pipelines.pipeline.create({
          inputs: this.normalize(raw),
          ...(options?.key === undefined ? {} : { key: options.key }),
        }),
      );
    });
  }

  /** Execute a fresh flow, or refresh the existing business-keyed flow. */
  async run(...args: Args<I>): Promise<R> {
    return (await this.runDetailed(...args)).results;
  }

  /** Return results together with persistent IDs and execution statistics. */
  runDetailed(...[raw, options]: Args<I>) {
    return this.executeDetailed(raw, options);
  }

  /** Return after initial status persistence. Serialized work waits for earlier runs before starting. */
  async startRun(...[raw, options]: Args<I>): Promise<RunHandle<R>> {
    let started!: (run: RunRecord) => void;
    let failed!: (error: unknown) => void;
    const startup = new Promise<RunRecord>((resolve, reject) => {
      started = resolve;
      failed = reject;
    });
    const completion = this.executeDetailed(raw, {
      ...options,
      onStatus: (run) => {
        started(run);
        return options?.onStatus?.(run);
      },
    }).then((result) => result.results);
    // Background errors stay observable through wait(), without an unhandled rejection.
    void completion.catch(failed);
    const initial = await startup;
    const flow = await this.load(initial.flowId);
    return {
      flowId: initial.flowId,
      runId: initial.id,
      wait: () => completion,
      getStatus: async () => {
        const status = await flow.getStatus(initial.id);
        if (!status) {
          throw new Error('Run not found');
        }
        return status;
      },
      onStatus: (observer) => flow.onStatus(observer, { runId: initial.id }),
      watch: (watchOptions) => flow.watch(initial.id, watchOptions),
    };
  }

  private executeDetailed(raw: InputValues<I> | undefined, options: RunOptions | undefined) {
    // Serialize keyed convenience runs in this binding; distributed claims are a roadmap item.
    return this.runtime.execute((signal) =>
      this.serialized(async () => {
        signal.throwIfAborted();
        const inputs = this.normalize(raw);
        const existing = options?.key === undefined ? undefined : await this.findKey(options.key);
        const flow = existing
          ? await this.load(existing.id)
          : this.wrap(
              await this.engine.pipelines.pipeline.create({
                inputs,
                ...(options?.key === undefined ? {} : { key: options.key }),
              }),
            );
        if (existing) {
          await flow.setInputs(inputs);
        }
        const run = await flow[admittedRefresh](signal, options?.onStatus);
        return {
          results: await flow.getOutput(),
          flowId: flow.id,
          runId: run.id,
          stats: {
            executed: run.tasks.filter((task) => task.status === 'completed').length,
            reused: run.tasks.filter((task) => task.status === 'cached').length,
          },
        };
      }),
    );
  }
}
