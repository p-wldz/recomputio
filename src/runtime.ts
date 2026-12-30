import type { StorageAdapter } from './storage.js';
import type { RunRecord } from './types.js';

export interface StopOptions {
  /** Finish active runs or request cooperative cancellation. */
  strategy?: 'graceful' | 'cancel';
}

/** Owns execution admission and active runs, independently of pipeline definitions. */
export class Runtime {
  private state: 'idle' | 'running' | 'paused' | 'stopping' | 'stopped' | 'disposed' = 'idle';
  private readonly active = new Map<Promise<unknown>, AbortController>();
  private stopping?: Promise<void>;
  private readonly observers = new Set<
    (pipelineId: string, run: RunRecord, revision: number) => void
  >();

  constructor(
    readonly storage: StorageAdapter,
    private readonly autoStart = true,
  ) {}

  get status() {
    return this.state;
  }

  start() {
    if (this.state === 'disposed' || this.state === 'stopping') {
      throw new Error(`Cannot start runtime: ${this.state}`);
    }

    this.state = 'running';
  }

  pause() {
    if (this.state !== 'running') {
      throw new Error('Runtime is not running');
    }
    this.state = 'paused';
  }

  /** Reject new work when this runtime has been paused or stopped. */
  assertRunning() {
    if (this.state === 'idle' && this.autoStart) {
      this.start();
    }
    if (this.state !== 'running') {
      throw new Error(`Runtime is ${this.state}`);
    }
  }

  async execute<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.assertRunning();

    const controller = new AbortController();
    const operation = Promise.resolve().then(() => work(controller.signal));
    this.active.set(operation, controller);

    try {
      return await operation;
    } finally {
      this.active.delete(operation);
    }
  }

  stop(options: StopOptions = {}): Promise<void> {
    if (this.state === 'disposed') {
      return Promise.resolve();
    }
    if (this.stopping) {
      return this.stopping;
    }

    this.state = 'stopping';
    if (options.strategy === 'cancel') {
      for (const controller of this.active.values()) {
        controller.abort();
      }
    }

    const completion = Promise.allSettled([...this.active.keys()]).then(() => {
      this.state = 'stopped';
      delete this.stopping;
    });

    this.stopping = completion;
    return completion;
  }

  async dispose() {
    await this.stop({ strategy: 'cancel' });
    this.state = 'disposed';
    this.observers.clear();
  }

  /** Subscribe to committed status snapshots; returns a cleanup function. */
  onStatus(observer: (pipelineId: string, run: RunRecord, revision: number) => void) {
    this.observers.add(observer);
    return () => {
      this.observers.delete(observer);
    };
  }

  publish(pipelineId: string, run: RunRecord, revision: number) {
    for (const observer of this.observers) {
      try {
        // Async observers are not awaited; rejected promises are isolated as well.
        void Promise.resolve(observer(pipelineId, structuredClone(run), revision)).catch(
          () => undefined,
        );
      } catch {
        // Observability must not change execution outcomes.
      }
    }
  }

  async getActiveRuns(): Promise<RunRecord[]> {
    return (await this.storage.list()).flatMap((flow) =>
      flow.runs.filter((run) => run.status === 'running'),
    );
  }
}
