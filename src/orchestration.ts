import { randomUUID } from 'node:crypto';

export type OrchestrationTaskStatus =
  'queued' | 'running' | 'retrying' | 'completed' | 'failed' | 'cancelled';

export interface TaskFailure {
  attempt: number;
  message: string;
  code?: string;
  retryable: boolean;
  occurredAt: string;
}

export interface OrchestrationJob {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  cancellationRequested: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OrchestrationTask {
  id: string;
  jobId: string;
  key: string;
  status: OrchestrationTaskStatus;
  retryable: boolean;
  maxAttempts: number;
  dependsOn: string[];
  attempts: number;
  retryAfter?: string | undefined;
  lastError?: TaskFailure | undefined;
  failureHistory: TaskFailure[];
  heartbeatAt?: string | undefined;
  progress?: unknown | undefined;
  cancellationRequested: boolean;
  result?: unknown | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface DurableEvent {
  id: string;
  jobId: string;
  taskId?: string | undefined;
  type: string;
  payload: unknown;
  createdAt: string;
}

export interface CreateTaskInput {
  id?: string;
  key: string;
  retryable?: boolean;
  maxAttempts?: number;
  dependsOn?: readonly string[];
}

export interface OrchestrationAdapter {
  createJob(job?: { id?: string }): Promise<OrchestrationJob>;
  createTasks(jobId: string, tasks: readonly CreateTaskInput[]): Promise<OrchestrationTask[]>;
  claimNextRunnable(now?: Date): Promise<OrchestrationTask | undefined>;
  updateTaskStatus(
    taskId: string,
    status: OrchestrationTaskStatus,
    details?: { retryAfter?: Date; error?: TaskFailure },
  ): Promise<OrchestrationTask>;
  updateHeartbeat(taskId: string, at?: Date): Promise<void>;
  recordTaskProgress(taskId: string, progress: unknown): Promise<void>;
  recordTaskFailure(taskId: string, failure: TaskFailure): Promise<OrchestrationTask>;
  requestCancellation(scope: { jobId: string; taskId?: string }): Promise<void>;
  recoverStaleRunningTasks(olderThan: Date): Promise<OrchestrationTask[]>;
  getJob(jobId: string): Promise<OrchestrationJob | undefined>;
  getTask(taskId: string): Promise<OrchestrationTask | undefined>;
  listTasks(jobId: string): Promise<OrchestrationTask[]>;
  persistEvent(event: Omit<DurableEvent, 'createdAt'> & { createdAt?: string }): Promise<void>;
  listEvents(jobId: string): Promise<DurableEvent[]>;
  completeTask(taskId: string, result: unknown): Promise<OrchestrationTask>;
  nextRetryAt(): Promise<Date | undefined>;
}

const clone = <T>(value: T): T => structuredClone(value);
const timestamp = (date = new Date()) => date.toISOString();
const eventId = (type: string, taskId: string, attempt: number) => `${type}:${taskId}:${attempt}`;

function validateAttempts(maxAttempts: number) {
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error('maxAttempts must be a positive integer');
  }
}

function validateDependencyGraph(tasks: readonly OrchestrationTask[], jobId: string) {
  const graph = new Map(
    tasks.filter((task) => task.jobId === jobId).map((task) => [task.id, task.dependsOn]),
  );
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error(`Task dependency cycle includes: ${id}`);
    visiting.add(id);
    for (const dependency of graph.get(id) ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of graph.keys()) visit(id);
}

function failure(error: unknown, attempt: number): TaskFailure {
  const value = error as { message?: unknown; code?: unknown; retryable?: unknown };
  return {
    attempt,
    message: value && typeof value.message === 'string' ? value.message : String(error),
    ...(typeof value?.code === 'string' ? { code: value.code } : {}),
    retryable: value?.retryable === true,
    occurredAt: timestamp(),
  };
}

/** An isolated adapter useful for tests and small embedded applications. */
export function memoryOrchestrationAdapter(): OrchestrationAdapter {
  const jobs = new Map<string, OrchestrationJob>();
  const tasks = new Map<string, OrchestrationTask>();
  const events = new Map<string, DurableEvent>();
  let tail = Promise.resolve();
  const serialized = <T>(operation: () => Promise<T>) => {
    const result = tail.then(operation);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const task = (id: string) => {
    const value = tasks.get(id);
    if (!value) {
      throw new Error(`Task not found: ${id}`);
    }
    return value;
  };
  const save = (value: OrchestrationTask) => {
    value.updatedAt = timestamp();
    tasks.set(value.id, clone(value));
    return clone(value);
  };
  const refreshJob = (jobId: string) => {
    const job = jobs.get(jobId);
    const values = [...tasks.values()].filter((value) => value.jobId === jobId);
    if (!job || values.length === 0) return;
    const terminal = values.every((value) =>
      ['completed', 'failed', 'cancelled'].includes(value.status),
    );
    if (terminal) {
      job.status =
        job.cancellationRequested || values.some((value) => value.status === 'cancelled')
          ? 'cancelled'
          : values.some((value) => value.status === 'failed')
            ? 'failed'
            : 'completed';
    } else if (values.some((value) => value.status === 'running' || value.status === 'retrying')) {
      job.status = 'running';
    }
    job.updatedAt = timestamp();
    jobs.set(job.id, clone(job));
  };
  const persistEvent = async (input: Omit<DurableEvent, 'createdAt'> & { createdAt?: string }) => {
    if (!events.has(input.id)) {
      events.set(input.id, clone({ ...input, createdAt: input.createdAt ?? timestamp() }));
    }
  };

  return {
    createJob: (input = {}) =>
      serialized(async () => {
        const now = timestamp();
        const job = {
          id: input.id ?? `job_${randomUUID()}`,
          status: 'queued' as const,
          cancellationRequested: false,
          createdAt: now,
          updatedAt: now,
        };
        if (jobs.has(job.id)) {
          throw new Error(`Job already exists: ${job.id}`);
        }
        jobs.set(job.id, clone(job));
        return clone(job);
      }),
    createTasks: (jobId, inputs) =>
      serialized(async () => {
        if (!jobs.has(jobId)) {
          throw new Error(`Job not found: ${jobId}`);
        }
        const suppliedIds = new Set(inputs.map((input) => input.id).filter(Boolean));
        for (const input of inputs) {
          for (const dependencyId of input.dependsOn ?? []) {
            if (
              (!tasks.has(dependencyId) || tasks.get(dependencyId)?.jobId !== jobId) &&
              !suppliedIds.has(dependencyId)
            ) {
              throw new Error(`Unknown task dependency: ${dependencyId}`);
            }
          }
        }
        const now = timestamp();
        const result: OrchestrationTask[] = [];
        try {
          for (const input of inputs) {
            const maxAttempts = input.maxAttempts ?? 1;
            validateAttempts(maxAttempts);
            const value: OrchestrationTask = {
              id: input.id ?? `task_${randomUUID()}`,
              jobId,
              key: input.key,
              status: 'queued',
              retryable: input.retryable ?? true,
              maxAttempts,
              dependsOn: [...(input.dependsOn ?? [])],
              attempts: 0,
              failureHistory: [],
              cancellationRequested: false,
              createdAt: now,
              updatedAt: now,
            };
            if (tasks.has(value.id) || result.some((taskValue) => taskValue.id === value.id)) {
              throw new Error(`Task already exists: ${value.id}`);
            }
            tasks.set(value.id, clone(value));
            result.push(value);
          }
          const ids = new Set([...tasks.keys(), ...result.map((value) => value.id)]);
          for (const value of result) {
            for (const dependencyId of value.dependsOn) {
              if (!ids.has(dependencyId)) {
                throw new Error(`Unknown task dependency: ${dependencyId}`);
              }
            }
          }
          validateDependencyGraph([...tasks.values(), ...result], jobId);
        } catch (error) {
          for (const value of result) tasks.delete(value.id);
          throw error;
        }
        return clone(result);
      }),
    claimNextRunnable: (now = new Date()) =>
      serialized(async () => {
        const candidate = [...tasks.values()].find((value) => {
          const job = jobs.get(value.jobId);
          return (
            (value.status === 'queued' || value.status === 'retrying') &&
            !value.cancellationRequested &&
            !job?.cancellationRequested &&
            value.dependsOn.every(
              (dependencyId) => tasks.get(dependencyId)?.status === 'completed',
            ) &&
            (!value.retryAfter || value.retryAfter <= timestamp(now))
          );
        });
        if (!candidate) {
          return undefined;
        }
        candidate.status = 'running';
        candidate.attempts += 1;
        candidate.heartbeatAt = timestamp(now);
        jobs.get(candidate.jobId)!.status = 'running';
        refreshJob(candidate.jobId);
        return save(candidate);
      }),
    updateTaskStatus: (id, status, details) =>
      serialized(async () => {
        const value = task(id);
        value.status = status;
        if (details?.retryAfter) value.retryAfter = timestamp(details.retryAfter);
        if (details?.error) {
          value.lastError = clone(details.error);
          value.failureHistory.push(clone(details.error));
        }
        if (status !== 'running') value.heartbeatAt = undefined;
        refreshJob(value.jobId);
        return save(value);
      }),
    updateHeartbeat: (id, at = new Date()) =>
      serialized(async () => {
        const value = task(id);
        if (value.status === 'running') {
          value.heartbeatAt = timestamp(at);
          save(value);
        }
      }),
    recordTaskProgress: async (id, progress) => {
      await serialized(async () => {
        const value = task(id);
        value.progress = clone(progress);
        save(value);
        await persistEvent({
          id: `progress:${id}:${randomUUID()}`,
          jobId: value.jobId,
          taskId: id,
          type: 'task.progress',
          payload: clone(progress),
        });
      });
    },
    recordTaskFailure: (id, value) =>
      serialized(async () => {
        const taskValue = task(id);
        if (
          taskValue.failureHistory.some((failureValue) => failureValue.attempt === value.attempt)
        ) {
          return clone(taskValue);
        }
        taskValue.lastError = clone(value);
        taskValue.failureHistory.push(clone(value));
        await persistEvent({
          id: eventId('failure', id, value.attempt),
          jobId: taskValue.jobId,
          taskId: id,
          type: 'task.failed',
          payload: clone(value),
        });
        return save(taskValue);
      }),
    requestCancellation: ({ jobId, taskId }) =>
      serialized(async () => {
        if (taskId) {
          const value = task(taskId);
          if (value.jobId !== jobId) throw new Error(`Task not found: ${taskId}`);
          value.cancellationRequested = true;
          if (value.status === 'queued' || value.status === 'retrying') value.status = 'cancelled';
          save(value);
          refreshJob(value.jobId);
          await persistEvent({
            id: eventId('cancelled', value.id, value.attempts),
            jobId: value.jobId,
            taskId: value.id,
            type: 'task.cancelled',
            payload: { attempt: value.attempts },
          });
        } else {
          const job = jobs.get(jobId);
          if (!job) throw new Error(`Job not found: ${jobId}`);
          job.cancellationRequested = true;
          job.updatedAt = timestamp();
          for (const value of tasks.values()) {
            if (value.jobId === jobId) {
              value.cancellationRequested = true;
              if (value.status === 'queued' || value.status === 'retrying') {
                value.status = 'cancelled';
              }
              save(value);
              await persistEvent({
                id: eventId('cancelled', value.id, value.attempts),
                jobId: value.jobId,
                taskId: value.id,
                type: 'task.cancelled',
                payload: { attempt: value.attempts },
              });
            }
          }
          jobs.set(job.id, clone(job));
          refreshJob(job.id);
        }
      }),
    recoverStaleRunningTasks: (olderThan) =>
      serialized(async () => {
        const result: OrchestrationTask[] = [];
        for (const value of tasks.values()) {
          if (
            value.status !== 'running' ||
            !value.heartbeatAt ||
            value.heartbeatAt >= timestamp(olderThan)
          )
            continue;
          const canRetry = !value.cancellationRequested && value.attempts < value.maxAttempts;
          value.status = value.cancellationRequested
            ? 'cancelled'
            : canRetry && value.retryable
              ? 'retrying'
              : 'failed';
          value.heartbeatAt = undefined;
          const recovered = save(value);
          refreshJob(value.jobId);
          result.push(recovered);
          await persistEvent({
            id: eventId('recovery', value.id, value.attempts),
            jobId: value.jobId,
            taskId: value.id,
            type: 'task.recovered',
            payload: { status: value.status, attempt: value.attempts },
          });
        }
        return result;
      }),
    getJob: async (id) => clone(jobs.get(id)),
    getTask: async (id) => clone(tasks.get(id)),
    listTasks: async (_jobId) =>
      clone([...tasks.values()].filter((value) => value.jobId === _jobId)),
    persistEvent,
    listEvents: async (jobId) =>
      clone([...events.values()].filter((value) => value.jobId === jobId)),
    nextRetryAt: async () => {
      const values = [...tasks.values()]
        .filter((value) => value.status === 'retrying' && value.retryAfter)
        .map((value) => new Date(value.retryAfter!));
      return values.length
        ? new Date(Math.min(...values.map((value) => value.getTime())))
        : undefined;
    },
    completeTask: (id, result) =>
      serialized(async () => {
        const value = task(id);
        if (value.status === 'completed') return clone(value);
        value.result = clone(result);
        value.status = 'completed';
        value.heartbeatAt = undefined;
        const saved = save(value);
        refreshJob(value.jobId);
        await persistEvent({
          id: eventId('completed', id, value.attempts),
          jobId: value.jobId,
          taskId: id,
          type: 'task.completed',
          payload: { attempt: value.attempts },
        });
        return saved;
      }),
  };
}

export interface SqliteClient {
  exec(sql: string): Promise<void>;
  run(sql: string, parameters?: readonly unknown[]): Promise<void>;
  get<T>(sql: string, parameters?: readonly unknown[]): Promise<T | undefined>;
  all<T>(sql: string, parameters?: readonly unknown[]): Promise<T[]>;
  transaction<T>(operation: () => Promise<T>): Promise<T>;
}

/** SQLite adapter contract. The caller supplies and owns the SQLite client. */
export function sqliteOrchestrationAdapter(database: SqliteClient): OrchestrationAdapter {
  const json = (value: unknown) => JSON.stringify(value);
  const parse = <T>(value: string): T => JSON.parse(value) as T;
  const readTask = (row: Record<string, unknown> | undefined): OrchestrationTask | undefined => {
    if (!row) return undefined;
    return {
      id: String(row.id),
      jobId: String(row.job_id),
      key: String(row.task_key),
      status: row.status as OrchestrationTaskStatus,
      retryable: Boolean(row.retryable),
      maxAttempts: Number(row.max_attempts),
      dependsOn: parse<string[]>(String(row.depends_on ?? '[]')),
      attempts: Number(row.attempts),
      retryAfter: row.retry_after as string | undefined,
      lastError: row.last_error ? parse<TaskFailure>(String(row.last_error)) : undefined,
      failureHistory: parse<TaskFailure[]>(String(row.failure_history)),
      heartbeatAt: row.heartbeat_at as string | undefined,
      progress:
        row.progress === null || row.progress === undefined
          ? undefined
          : parse(String(row.progress)),
      cancellationRequested: Boolean(row.cancelled),
      result:
        row.result === null || row.result === undefined ? undefined : parse(String(row.result)),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  };
  const ready = (async () => {
    await database.exec(`
    CREATE TABLE IF NOT EXISTS recomputio_jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, cancellation_requested INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recomputio_tasks (id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES recomputio_jobs(id), task_key TEXT NOT NULL, status TEXT NOT NULL, retryable INTEGER NOT NULL, max_attempts INTEGER NOT NULL, attempts INTEGER NOT NULL, depends_on TEXT NOT NULL, retry_after TEXT, last_error TEXT, failure_history TEXT NOT NULL, heartbeat_at TEXT, progress TEXT, cancelled INTEGER NOT NULL, result TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS recomputio_tasks_runnable ON recomputio_tasks(status, retry_after);
    CREATE TABLE IF NOT EXISTS recomputio_events (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, task_id TEXT, type TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
    `);
    const columns = await database.all<{ name: string }>('PRAGMA table_info(recomputio_tasks)');
    const names = new Set(columns.map((column) => column.name));
    if (!names.has('retryable')) {
      await database.run(
        'ALTER TABLE recomputio_tasks ADD COLUMN retryable INTEGER NOT NULL DEFAULT 1',
      );
    }
    if (!names.has('depends_on')) {
      await database.run(
        "ALTER TABLE recomputio_tasks ADD COLUMN depends_on TEXT NOT NULL DEFAULT '[]'",
      );
    }
    if (!names.has('progress')) {
      await database.run('ALTER TABLE recomputio_tasks ADD COLUMN progress TEXT');
    }
  })();
  const getTask = async (id: string) => (
    await ready,
    readTask(
      await database.get<Record<string, unknown>>('SELECT * FROM recomputio_tasks WHERE id = ?', [
        id,
      ]),
    )
  );
  const refreshJob = async (jobId: string) => {
    const job = await database.get<Record<string, unknown>>(
      'SELECT * FROM recomputio_jobs WHERE id = ?',
      [jobId],
    );
    const values = await database.all<Record<string, unknown>>(
      'SELECT status FROM recomputio_tasks WHERE job_id = ?',
      [jobId],
    );
    if (!job || values.length === 0) return;
    const statuses = values.map((value) => String(value.status));
    const terminal = statuses.every((status) =>
      ['completed', 'failed', 'cancelled'].includes(status),
    );
    const status = terminal
      ? Number(job.cancellation_requested) || statuses.includes('cancelled')
        ? 'cancelled'
        : statuses.includes('failed')
          ? 'failed'
          : 'completed'
      : statuses.some((value) => value === 'running' || value === 'retrying')
        ? 'running'
        : String(job.status);
    await database.run('UPDATE recomputio_jobs SET status = ?, updated_at = ? WHERE id = ?', [
      status,
      timestamp(),
      jobId,
    ]);
  };
  return {
    async createJob(input = {}) {
      await ready;
      const now = timestamp();
      const job = {
        id: input.id ?? `job_${randomUUID()}`,
        status: 'queued' as const,
        cancellationRequested: false,
        createdAt: now,
        updatedAt: now,
      };
      await database.run('INSERT INTO recomputio_jobs VALUES (?, ?, ?, ?, ?)', [
        job.id,
        job.status,
        0,
        now,
        now,
      ]);
      return job;
    },
    async createTasks(jobId, inputs) {
      await ready;
      const job = await database.get<{ id: string }>(
        'SELECT id FROM recomputio_jobs WHERE id = ?',
        [jobId],
      );
      if (!job) throw new Error(`Job not found: ${jobId}`);
      const now = timestamp();
      const suppliedIds = new Set(inputs.map((input) => input.id).filter(Boolean));
      for (const input of inputs) {
        for (const dependencyId of input.dependsOn ?? []) {
          if (suppliedIds.has(dependencyId)) continue;
          const dependency = await database.get<{ id: string }>(
            'SELECT id FROM recomputio_tasks WHERE id = ? AND job_id = ?',
            [dependencyId, jobId],
          );
          if (!dependency) throw new Error(`Unknown task dependency: ${dependencyId}`);
        }
      }
      return database.transaction(async () => {
        const result: OrchestrationTask[] = [];
        for (const input of inputs) {
          const max = input.maxAttempts ?? 1;
          validateAttempts(max);
          const value: OrchestrationTask = {
            id: input.id ?? `task_${randomUUID()}`,
            jobId,
            key: input.key,
            status: 'queued',
            retryable: input.retryable ?? true,
            maxAttempts: max,
            dependsOn: [...(input.dependsOn ?? [])],
            attempts: 0,
            failureHistory: [],
            cancellationRequested: false,
            createdAt: now,
            updatedAt: now,
          };
          await database.run(
            'INSERT INTO recomputio_tasks (id, job_id, task_key, status, retryable, max_attempts, attempts, depends_on, retry_after, last_error, failure_history, heartbeat_at, progress, cancelled, result, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [
              value.id,
              jobId,
              value.key,
              value.status,
              value.retryable ? 1 : 0,
              max,
              0,
              json(value.dependsOn),
              null,
              null,
              json([]),
              null,
              null,
              0,
              null,
              now,
              now,
            ],
          );
          result.push(value);
        }
        const rows = await database.all<Record<string, unknown>>(
          'SELECT * FROM recomputio_tasks WHERE job_id = ?',
          [jobId],
        );
        validateDependencyGraph(
          rows.map((row) => readTask(row)!),
          jobId,
        );
        return result;
      });
    },
    async claimNextRunnable(at = new Date()) {
      await ready;
      return database.transaction(async () => {
        const row = await database.get<Record<string, unknown>>(
          "SELECT t.* FROM recomputio_tasks t JOIN recomputio_jobs j ON j.id = t.job_id WHERE t.status IN ('queued', 'retrying') AND t.cancelled = 0 AND j.cancellation_requested = 0 AND NOT EXISTS (SELECT 1 FROM json_each(t.depends_on) dependency JOIN recomputio_tasks prerequisite ON prerequisite.id = dependency.value WHERE prerequisite.status != 'completed') AND (t.retry_after IS NULL OR t.retry_after <= ?) ORDER BY t.created_at, t.id LIMIT 1",
          [timestamp(at)],
        );
        if (!row) return undefined;
        const id = String(row.id);
        const now = timestamp(at);
        await database.run(
          "UPDATE recomputio_tasks SET status = 'running', attempts = attempts + 1, heartbeat_at = ?, updated_at = ? WHERE id = ? AND status IN ('queued', 'retrying')",
          [now, now, id],
        );
        await database.run(
          "UPDATE recomputio_jobs SET status = 'running', updated_at = ? WHERE id = ?",
          [now, String(row.job_id)],
        );
        await refreshJob(String(row.job_id));
        return getTask(id);
      });
    },
    async updateTaskStatus(id, status, details) {
      await ready;
      const now = timestamp();
      await database.run(
        "UPDATE recomputio_tasks SET status = ?, retry_after = COALESCE(?, retry_after), last_error = COALESCE(?, last_error), heartbeat_at = CASE WHEN ? = 'running' THEN heartbeat_at ELSE NULL END, updated_at = ? WHERE id = ?",
        [
          status,
          details?.retryAfter ? timestamp(details.retryAfter) : null,
          details?.error ? json(details.error) : null,
          status,
          now,
          id,
        ],
      );
      const value = await getTask(id);
      if (!value) throw new Error(`Task not found: ${id}`);
      await refreshJob(value.jobId);
      return value;
    },
    async updateHeartbeat(id, at = new Date()) {
      await ready;
      await database.run(
        "UPDATE recomputio_tasks SET heartbeat_at = ?, updated_at = ? WHERE id = ? AND status = 'running'",
        [timestamp(at), timestamp(at), id],
      );
    },
    async recordTaskProgress(id, progress) {
      await ready;
      await database.run('UPDATE recomputio_tasks SET progress = ?, updated_at = ? WHERE id = ?', [
        json(progress),
        timestamp(),
        id,
      ]);
      const value = await getTask(id);
      if (!value) throw new Error(`Task not found: ${id}`);
      await this.persistEvent({
        id: `progress:${id}:${randomUUID()}`,
        jobId: value.jobId,
        taskId: id,
        type: 'task.progress',
        payload: progress,
      });
    },
    async recordTaskFailure(id, value) {
      await ready;
      const existing = await getTask(id);
      if (!existing) throw new Error(`Task not found: ${id}`);
      if (existing.failureHistory.some((failureValue) => failureValue.attempt === value.attempt)) {
        return existing;
      }
      await database.run(
        "UPDATE recomputio_tasks SET last_error = ?, failure_history = json_insert(failure_history, '$[#]', json(?)), updated_at = ? WHERE id = ?",
        [json(value), json(value), timestamp(), id],
      );
      const result = await getTask(id);
      if (!result) throw new Error(`Task not found: ${id}`);
      await refreshJob(result.jobId);
      await this.persistEvent({
        id: eventId('failure', id, value.attempt),
        jobId: result.jobId,
        taskId: id,
        type: 'task.failed',
        payload: value,
      });
      return result;
    },
    async requestCancellation({ jobId, taskId }) {
      await ready;
      if (taskId) {
        const task = await database.get<{ id: string }>(
          'SELECT id FROM recomputio_tasks WHERE id = ? AND job_id = ?',
          [taskId, jobId],
        );
        if (!task) throw new Error(`Task not found: ${taskId}`);
        await database.run(
          "UPDATE recomputio_tasks SET cancelled = 1, status = CASE WHEN status IN ('queued', 'retrying') THEN 'cancelled' ELSE status END, updated_at = ? WHERE id = ? AND job_id = ?",
          [timestamp(), taskId, jobId],
        );
      } else {
        const job = await database.get<{ id: string }>(
          'SELECT id FROM recomputio_jobs WHERE id = ?',
          [jobId],
        );
        if (!job) throw new Error(`Job not found: ${jobId}`);
        await database.transaction(async () => {
          await database.run(
            'UPDATE recomputio_jobs SET cancellation_requested = 1, updated_at = ? WHERE id = ?',
            [timestamp(), jobId],
          );
          await database.run(
            "UPDATE recomputio_tasks SET cancelled = 1, status = CASE WHEN status IN ('queued', 'retrying') THEN 'cancelled' ELSE status END, updated_at = ? WHERE job_id = ?",
            [timestamp(), jobId],
          );
        });
      }
      await refreshJob(jobId);
      await this.persistEvent({
        id: `cancellation:${jobId}:${taskId ?? 'job'}`,
        jobId,
        ...(taskId ? { taskId } : {}),
        type: 'task.cancel.requested',
        payload: { taskId },
      });
    },
    async recoverStaleRunningTasks(olderThan) {
      await ready;
      return database.transaction(async () => {
        const rows = await database.all<Record<string, unknown>>(
          "SELECT * FROM recomputio_tasks WHERE status = 'running' AND heartbeat_at IS NOT NULL AND heartbeat_at < ?",
          [timestamp(olderThan)],
        );
        const result: OrchestrationTask[] = [];
        for (const row of rows) {
          const value = readTask(row)!;
          const status = value.cancellationRequested
            ? 'cancelled'
            : value.retryable && value.attempts < value.maxAttempts
              ? 'retrying'
              : 'failed';
          await database.run(
            'UPDATE recomputio_tasks SET status = ?, heartbeat_at = NULL, updated_at = ? WHERE id = ?',
            [status, timestamp(), value.id],
          );
          result.push((await getTask(value.id))!);
          await refreshJob(value.jobId);
          await this.persistEvent({
            id: eventId('recovery', value.id, value.attempts),
            jobId: value.jobId,
            taskId: value.id,
            type: 'task.recovered',
            payload: { status, attempt: value.attempts },
          });
        }
        return result;
      });
    },
    async getJob(id) {
      await ready;
      const row = await database.get<Record<string, unknown>>(
        'SELECT * FROM recomputio_jobs WHERE id = ?',
        [id],
      );
      return row
        ? {
            id: String(row.id),
            status: row.status as OrchestrationJob['status'],
            cancellationRequested: Boolean(row.cancellation_requested),
            createdAt: String(row.created_at),
            updatedAt: String(row.updated_at),
          }
        : undefined;
    },
    async getTask(id) {
      await ready;
      return getTask(id);
    },
    async listTasks(jobId) {
      await ready;
      return (
        await database.all<Record<string, unknown>>(
          'SELECT * FROM recomputio_tasks WHERE job_id = ? ORDER BY created_at, id',
          [jobId],
        )
      ).map((row) => readTask(row)!);
    },
    async persistEvent(input) {
      await ready;
      await database.run('INSERT OR IGNORE INTO recomputio_events VALUES (?, ?, ?, ?, ?, ?)', [
        input.id,
        input.jobId,
        input.taskId ?? null,
        input.type,
        json(input.payload),
        input.createdAt ?? timestamp(),
      ]);
    },
    async listEvents(jobId) {
      await ready;
      return (
        await database.all<Record<string, unknown>>(
          'SELECT * FROM recomputio_events WHERE job_id = ? ORDER BY created_at, id',
          [jobId],
        )
      ).map((row) => ({
        id: String(row.id),
        jobId: String(row.job_id),
        taskId: row.task_id as string | undefined,
        type: String(row.type),
        payload: parse(String(row.payload)),
        createdAt: String(row.created_at),
      }));
    },
    async nextRetryAt() {
      await ready;
      const row = await database.get<{ retry_after?: string }>(
        "SELECT MIN(retry_after) AS retry_after FROM recomputio_tasks WHERE status = 'retrying' AND retry_after IS NOT NULL",
      );
      return row?.retry_after ? new Date(row.retry_after) : undefined;
    },
    async completeTask(id, result) {
      await ready;
      const value = await getTask(id);
      if (!value) throw new Error(`Task not found: ${id}`);
      if (value.status === 'completed') return value;
      await database.run(
        "UPDATE recomputio_tasks SET status = 'completed', result = ?, heartbeat_at = NULL, updated_at = ? WHERE id = ?",
        [json(result), timestamp(), id],
      );
      const saved = (await getTask(id))!;
      await refreshJob(saved.jobId);
      await this.persistEvent({
        id: eventId('completed', id, saved.attempts),
        jobId: saved.jobId,
        taskId: id,
        type: 'task.completed',
        payload: { attempt: saved.attempts },
      });
      return saved;
    },
  };
}

export interface OrchestrationTaskContext {
  readonly task: OrchestrationTask;
  readonly signal: AbortSignal;
  heartbeat(): Promise<void>;
  reportProgress(progress: unknown): Promise<void>;
}

export interface OrchestrationRunnerOptions {
  heartbeatIntervalMs?: number;
  recoveryAgeMs?: number;
  retryPollIntervalMs?: number;
}

/** Runs exactly one claimed task at a time; retries are always bounded by maxAttempts. */
export class SequentialRunner {
  private controller: AbortController | undefined;

  constructor(
    private readonly adapter: OrchestrationAdapter,
    private readonly options: OrchestrationRunnerOptions = {},
  ) {}

  /** Request cooperative cancellation of the currently running task and runner loop. */
  cancel() {
    this.controller?.abort();
  }

  async run(
    executors: Readonly<
      Record<string, (context: OrchestrationTaskContext) => unknown | Promise<unknown>>
    >,
  ): Promise<void> {
    const heartbeatIntervalMs = this.options.heartbeatIntervalMs ?? 10_000;
    const recoveryAgeMs = this.options.recoveryAgeMs ?? heartbeatIntervalMs * 3;
    const retryPollIntervalMs = this.options.retryPollIntervalMs ?? 250;
    const controller = new AbortController();
    if (this.controller) {
      throw new Error('Runner is already running');
    }
    this.controller = controller;
    try {
      await this.adapter.recoverStaleRunningTasks(new Date(Date.now() - recoveryAgeMs));
      while (!controller.signal.aborted) {
        const task = await this.adapter.claimNextRunnable();
        if (!task) {
          const nextRetry = await this.adapter.nextRetryAt();
          if (!nextRetry) return;
          const remaining = nextRetry.getTime() - Date.now();
          const delay = remaining > 0 ? remaining : retryPollIntervalMs;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, delay);
            controller.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
          continue;
        }
        const execute = executors[task.key];
        if (!execute) {
          await this.adapter.recordTaskFailure(task.id, {
            attempt: task.attempts,
            message: `No executor for task: ${task.key}`,
            retryable: false,
            occurredAt: timestamp(),
          });
          await this.adapter.updateTaskStatus(task.id, 'failed');
          continue;
        }
        const heartbeat = async () => this.adapter.updateHeartbeat(task.id);
        const timer = setInterval(() => {
          void this.adapter.getTask(task.id).then((current) => {
            if (current?.cancellationRequested) {
              controller.abort();
            }
          });
          void heartbeat();
        }, heartbeatIntervalMs);
        try {
          const result = await execute({
            task,
            signal: controller.signal,
            heartbeat,
            reportProgress: (progress) => this.adapter.recordTaskProgress(task.id, progress),
          });
          const current = await this.adapter.getTask(task.id);
          if (controller.signal.aborted || current?.cancellationRequested) {
            await this.adapter.updateTaskStatus(task.id, 'cancelled');
          } else {
            await this.adapter.completeTask(task.id, result);
          }
        } catch (error) {
          const current = await this.adapter.getTask(task.id);
          if (controller.signal.aborted || current?.cancellationRequested) {
            await this.adapter.updateTaskStatus(task.id, 'cancelled');
            continue;
          }
          const value = failure(error, task.attempts);
          await this.adapter.recordTaskFailure(task.id, value);
          const retry =
            task.retryable &&
            value.retryable &&
            current &&
            current.attempts < current.maxAttempts &&
            !current.cancellationRequested;
          const retryAfter = (error as { retryAfter?: Date }).retryAfter;
          await this.adapter.updateTaskStatus(
            task.id,
            retry ? 'retrying' : 'failed',
            retry && retryAfter ? { retryAfter } : undefined,
          );
        } finally {
          clearInterval(timer);
        }
      }
    } finally {
      this.controller = undefined;
    }
  }
}

export { failure as orchestrationFailure };
