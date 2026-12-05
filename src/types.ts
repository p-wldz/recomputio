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
  step<T>(name: string, execute: () => T | Promise<T>): Promise<T>;
}

export interface TaskDefinition {
  key: string;
  version: string;
  name: string;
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
  | 'waiting'
  | 'running'
  | 'completed'
  | 'cached'
  | 'failed'
  | 'outside'
  | 'blocked'
  | 'cancelled';

export interface TaskState {
  key: string;
  name: string;
  status: TaskStatus;
  waitingFor: string[];
  activity?: string;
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
  tasks: TaskState[];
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
