export interface Ref<T = unknown> {
  readonly key: string;
  readonly kind: 'input' | 'task';
  readonly project: (value: unknown) => unknown;
  readonly __type?: T;
  select<U>(selector: (value: T) => U): Ref<U>;
}

export type Refs = Record<string, Ref>;

export type Values<R extends Refs> = {
  [K in keyof R]: R[K] extends Ref<infer T> ? T : never;
};

export interface Context {
  readonly flowId: string;
  readonly runId: string;
  readonly executionId: string;
  readonly signal: AbortSignal;
  setActivity(message: string): Promise<void>;
  /** Helpers for declaring a total once and advancing measurable progress. */
  readonly progress: TaskProgressReporter;
  /** Persist measurable task-local progress without changing the activity. */
  reportProgress(progress: TaskProgress): Promise<void>;
  step<T>(name: string, execute: () => T | Promise<T>): Promise<T>;
}

export interface TaskProgress {
  /** Number of completed measurable work units. */
  completed: number;
  /** Total number of measurable work units. */
  total: number;
  /** Optional explanation of the current measurable unit. */
  message?: string;
}

export interface TaskProgressReporter {
  /** Set the measurable total and initialize progress at zero. */
  setTotal(total: number, message?: string): Promise<void>;
  /** Advance measurable progress by one or more units after a total has been set. */
  increment(message?: string, amount?: number): Promise<void>;
}

export interface TaskDefinition {
  key: string;
  version: string;
  name: string;
  progressTotal?: number;
  deps: Refs;
  execute: (values: Record<string, unknown>, context: Context) => unknown;
}

export interface Pipeline<I extends Refs = Refs, O extends Refs = Refs, P extends string = string> {
  id: P;
  inputs: I;
  outputs: O;
  tasks: readonly TaskDefinition[];
}

export type TaskStatus =
  'waiting' | 'running' | 'completed' | 'cached' | 'failed' | 'outside' | 'blocked' | 'cancelled';

export interface TaskState {
  key: string;
  name: string;
  status: TaskStatus;
  waitingFor: string[];
  activity?: string;
  progress?: TaskProgress;
  executionId?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface RunRecord {
  id: string;
  flowId: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  startedAt?: string;
  finishedAt?: string;
  progress: RunProgress;
  tasks: TaskState[];
}

/** A locally executing run whose initial status has already been saved. */
export interface RunHandle<T> {
  readonly flowId: string;
  readonly runId: string;
  /** Resolve the inferred mapped output, or reject with the execution/projection error. */
  wait(): Promise<T>;
  /** Read this run's persisted status, independently of later runs. */
  getStatus(): Promise<RunRecord>;
  /** Observe future local snapshots; returns unsubscribe. */
  onStatus(observer: (run: RunRecord) => void): () => void;
  /** Read saved status and local updates; abort stops watching, not execution. */
  watch(options?: { signal?: AbortSignal }): AsyncGenerator<RunRecord>;
}

export interface RunProgress {
  completed: number;
  total: number;
}

export interface ExecutionRecord {
  id: string;
  flowId: string;
  runId: string;
  taskKey: string;
  fingerprint: string;
  outputFingerprint?: string;
  output: unknown;
  dependencies: Record<string, string>;
  resolvedInputs: Record<string, unknown>;
  version: string;
  createdAt: string;
}

export interface FlowRecord {
  id: string;
  pipelineId: string;
  businessKey?: string;
  inputs: Record<string, unknown>;
  current: Record<string, string>;
  executions: ExecutionRecord[];
  runs: RunRecord[];
  revision: number;
}
