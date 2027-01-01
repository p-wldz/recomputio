import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { DatabaseSync } from 'node:sqlite';

import {
  SequentialRunner,
  memoryOrchestrationAdapter,
  sqliteOrchestrationAdapter,
} from '../dist/index.js';

function sqliteClient(database) {
  return {
    async exec(sql) {
      database.exec(sql);
    },
    async run(sql, parameters = []) {
      database.prepare(sql).run(...parameters);
    },
    async get(sql, parameters = []) {
      return database.prepare(sql).get(...parameters);
    },
    async all(sql, parameters = []) {
      return database.prepare(sql).all(...parameters);
    },
    async transaction(operation) {
      database.exec('BEGIN');
      try {
        const result = await operation();
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

test('claims are atomic and retry policy is bounded', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_claim' });
  await adapter.createTasks(job.id, [{ id: 'task_claim', key: 'work', maxAttempts: 2 }]);

  const claims = await Promise.all([adapter.claimNextRunnable(), adapter.claimNextRunnable()]);
  assert.equal(claims.filter(Boolean).length, 1);
  await adapter.updateTaskStatus('task_claim', 'retrying');

  const runner = new SequentialRunner(adapter, { heartbeatIntervalMs: 20 });
  let calls = 0;
  await runner.run({
    work: () => {
      calls += 1;
      const error = new Error('temporary');
      error.retryable = true;
      throw error;
    },
  });
  const task = await adapter.getTask('task_claim');
  assert.equal(calls, 1);
  assert.equal(task?.status, 'failed');
  assert.equal(task?.attempts, 2);
  assert.equal(task?.failureHistory.length, 1);
});

test('retryable failures run again and completion is idempotent', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_retry' });
  await adapter.createTasks(job.id, [{ id: 'task_retry', key: 'work', maxAttempts: 2 }]);
  let calls = 0;
  const runner = new SequentialRunner(adapter, { heartbeatIntervalMs: 20 });
  await runner.run({
    work: () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error('try again');
        error.retryable = true;
        throw error;
      }
      return { ok: true };
    },
  });
  const task = await adapter.getTask('task_retry');
  assert.equal(calls, 2);
  assert.equal(task?.status, 'completed');
  await adapter.completeTask('task_retry', { ok: true });
  assert.equal(
    (await adapter.listEvents(job.id)).filter((event) => event.type === 'task.completed').length,
    1,
  );
});

test('non-retryable failures stop immediately and persist failure events', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_non_retryable' });
  await adapter.createTasks(job.id, [
    { id: 'task_non_retryable', key: 'work', retryable: false, maxAttempts: 3 },
  ]);
  let calls = 0;
  await new SequentialRunner(adapter).run({
    work: () => {
      calls += 1;
      const error = new Error('permanent');
      error.retryable = true;
      throw error;
    },
  });
  assert.equal(calls, 1);
  assert.equal((await adapter.getTask('task_non_retryable'))?.status, 'failed');
  assert.equal((await adapter.getJob(job.id))?.status, 'failed');
  assert.equal(
    (await adapter.listEvents(job.id)).filter((event) => event.type === 'task.failed').length,
    1,
  );
});

test('retryAfter prevents early claims and dependencies gate runnable work', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_schedule' });
  await adapter.createTasks(job.id, [
    { id: 'task_first', key: 'first' },
    { id: 'task_second', key: 'second', dependsOn: ['task_first'] },
  ]);
  const first = await adapter.claimNextRunnable();
  assert.equal(first?.id, 'task_first');
  assert.equal((await adapter.claimNextRunnable())?.id, undefined);
  await adapter.completeTask('task_first', 1);
  const second = await adapter.claimNextRunnable();
  assert.equal(second?.id, 'task_second');

  await adapter.updateTaskStatus('task_second', 'retrying', {
    retryAfter: new Date(Date.now() + 50),
  });
  assert.equal(await adapter.claimNextRunnable(), undefined);
  assert.ok((await adapter.nextRetryAt()) instanceof Date);
  assert.equal((await adapter.claimNextRunnable(new Date(Date.now() + 100)))?.id, 'task_second');
});

test('dependency cycles are rejected without leaving partial tasks', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_cycle' });
  await assert.rejects(
    adapter.createTasks(job.id, [
      { id: 'task_cycle_a', key: 'a', dependsOn: ['task_cycle_b'] },
      { id: 'task_cycle_b', key: 'b', dependsOn: ['task_cycle_a'] },
    ]),
    /dependency cycle/,
  );
  assert.deepEqual(await adapter.listTasks(job.id), []);
});

test('memory task batches are atomic and failures are idempotent', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_memory_atomic' });
  await assert.rejects(
    adapter.createTasks(job.id, [
      { id: 'task_atomic_valid', key: 'valid' },
      { id: 'task_atomic_invalid', key: 'invalid', maxAttempts: 0 },
    ]),
    /maxAttempts/,
  );
  assert.deepEqual(await adapter.listTasks(job.id), []);

  await adapter.createTasks(job.id, [{ id: 'task_failure_once', key: 'work' }]);
  await adapter.claimNextRunnable();
  const failure = {
    attempt: 1,
    message: 'same attempt',
    retryable: false,
    occurredAt: new Date().toISOString(),
  };
  await adapter.recordTaskFailure('task_failure_once', failure);
  await adapter.recordTaskFailure('task_failure_once', failure);
  assert.equal((await adapter.getTask('task_failure_once'))?.failureHistory.length, 1);
  assert.equal(
    (await adapter.listEvents(job.id)).filter((event) => event.type === 'task.failed').length,
    1,
  );
});

test('runner waits for retryAfter before executing a retry', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_retry_after_runner' });
  await adapter.createTasks(job.id, [
    { id: 'task_retry_after_runner', key: 'work', maxAttempts: 2 },
  ]);
  let calls = 0;
  const started = Date.now();
  await new SequentialRunner(adapter, { heartbeatIntervalMs: 5 }).run({
    work: () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error('backoff');
        error.retryable = true;
        error.retryAfter = new Date(Date.now() + 30);
        throw error;
      }
      return 'done';
    },
  });
  assert.equal(calls, 2);
  assert.ok(Date.now() - started >= 20);
});

test('queued cancellation survives a later runner start', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_cancel' });
  await adapter.createTasks(job.id, [{ id: 'task_cancel', key: 'work' }]);
  await adapter.requestCancellation({ jobId: job.id });
  await new SequentialRunner(adapter).run({ work: () => assert.fail('cancelled task executed') });
  assert.equal((await adapter.getTask('task_cancel'))?.status, 'cancelled');
});

test('stale running tasks recover and running cancellation reaches the executor', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_recovery' });
  await adapter.createTasks(job.id, [{ id: 'task_stale', key: 'stale', maxAttempts: 2 }]);
  await adapter.claimNextRunnable(new Date('2020-01-01T00:00:00.000Z'));
  const recovered = await adapter.recoverStaleRunningTasks(new Date('2020-01-02T00:00:00.000Z'));
  assert.equal(recovered[0].status, 'retrying');
  assert.equal((await adapter.listEvents(job.id)).at(-1).type, 'task.recovered');

  const cancelJob = await adapter.createJob({ id: 'job_running_cancel' });
  await adapter.createTasks(cancelJob.id, [{ id: 'task_running_cancel', key: 'wait' }]);
  const runner = new SequentialRunner(adapter, { heartbeatIntervalMs: 5 });
  const running = runner.run({
    wait: ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', resolve, { once: true });
      }),
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await adapter.requestCancellation({ jobId: cancelJob.id, taskId: 'task_running_cancel' });
  await running;
  assert.equal((await adapter.getTask('task_running_cancel'))?.status, 'cancelled');
});

test('stale cancellation recovers as cancelled, not failed', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_stale_cancel' });
  await adapter.createTasks(job.id, [{ id: 'task_stale_cancel', key: 'work' }]);
  await adapter.claimNextRunnable(new Date('2020-01-01T00:00:00.000Z'));
  await adapter.requestCancellation({ jobId: job.id, taskId: 'task_stale_cancel' });
  const recovered = await adapter.recoverStaleRunningTasks(new Date('2020-01-02T00:00:00.000Z'));
  assert.equal(recovered[0].status, 'cancelled');
  assert.equal((await adapter.getJob(job.id))?.status, 'cancelled');
});

test('SQLite adapter persists state across adapter instances', async () => {
  const database = new DatabaseSync(':memory:');
  const client = sqliteClient(database);
  const first = sqliteOrchestrationAdapter(client);
  const job = await first.createJob({ id: 'job_sqlite' });
  await first.createTasks(job.id, [{ id: 'task_sqlite', key: 'work', maxAttempts: 2 }]);
  const claimed = await first.claimNextRunnable(new Date('2020-01-01T00:00:00.000Z'));
  assert.equal(claimed?.id, 'task_sqlite');

  const restarted = sqliteOrchestrationAdapter(client);
  const recovered = await restarted.recoverStaleRunningTasks(new Date('2020-01-02T00:00:00.000Z'));
  assert.equal(recovered[0].status, 'retrying');
  await restarted.completeTask('task_sqlite', { ok: true });
  assert.equal((await restarted.getJob(job.id))?.status, 'completed');
  assert.equal((await restarted.getTask('task_sqlite'))?.result.ok, true);
  database.close();
});

test('SQLite task batches roll back when validation fails', async () => {
  const database = new DatabaseSync(':memory:');
  const adapter = sqliteOrchestrationAdapter(sqliteClient(database));
  const job = await adapter.createJob({ id: 'job_sqlite_rollback' });
  await assert.rejects(
    adapter.createTasks(job.id, [
      { id: 'task_valid_then_invalid', key: 'valid' },
      { id: 'task_invalid', key: 'invalid', maxAttempts: 0 },
    ]),
    /maxAttempts/,
  );
  assert.deepEqual(await adapter.listTasks(job.id), []);
  database.close();
});

test('SQLite stale cancellation remains cancellation after recovery', async () => {
  const database = new DatabaseSync(':memory:');
  const adapter = sqliteOrchestrationAdapter(sqliteClient(database));
  const job = await adapter.createJob({ id: 'job_sqlite_stale_cancel' });
  await adapter.createTasks(job.id, [{ id: 'task_sqlite_stale_cancel', key: 'work' }]);
  await adapter.claimNextRunnable(new Date('2020-01-01T00:00:00.000Z'));
  await adapter.requestCancellation({ jobId: job.id, taskId: 'task_sqlite_stale_cancel' });
  const recovered = await adapter.recoverStaleRunningTasks(new Date('2020-01-02T00:00:00.000Z'));
  assert.equal(recovered[0].status, 'cancelled');
  assert.equal((await adapter.getJob(job.id))?.status, 'cancelled');
  database.close();
});

test('SQLite state survives a real process restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'recomputio-'));
  const filename = join(directory, 'orchestration.sqlite');
  const database = new DatabaseSync(filename);
  const client = sqliteClient(database);
  const adapter = sqliteOrchestrationAdapter(client);
  const job = await adapter.createJob({ id: 'job_process_restart' });
  await adapter.createTasks(job.id, [{ id: 'task_process_restart', key: 'work', maxAttempts: 2 }]);
  await adapter.claimNextRunnable(new Date('2020-01-01T00:00:00.000Z'));
  database.close();

  const childSource = `
    import { DatabaseSync } from 'node:sqlite';
    import { sqliteOrchestrationAdapter } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'dist/index.js')).href)};
    const database = new DatabaseSync(process.env.RECOMPUTIO_TEST_DB);
    const client = {
      async exec(sql) { database.exec(sql); },
      async run(sql, parameters = []) { database.prepare(sql).run(...parameters); },
      async get(sql, parameters = []) { return database.prepare(sql).get(...parameters); },
      async all(sql, parameters = []) { return database.prepare(sql).all(...parameters); },
      async transaction(operation) {
        database.exec('BEGIN');
        try { const result = await operation(); database.exec('COMMIT'); return result; }
        catch (error) { database.exec('ROLLBACK'); throw error; }
      },
    };
    const recovered = await sqliteOrchestrationAdapter(client).recoverStaleRunningTasks(new Date('2020-01-02T00:00:00.000Z'));
    console.log(recovered[0].status);
    database.close();
  `;
  try {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', childSource], {
      env: { ...process.env, RECOMPUTIO_TEST_DB: filename },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const exitCode = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /retrying/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('runner.cancel cooperatively stops the active task', async () => {
  const adapter = memoryOrchestrationAdapter();
  const job = await adapter.createJob({ id: 'job_runner_cancel' });
  await adapter.createTasks(job.id, [{ id: 'task_runner_cancel', key: 'wait' }]);
  const runner = new SequentialRunner(adapter, { heartbeatIntervalMs: 5 });
  const running = runner.run({
    wait: ({ signal }) =>
      new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true })),
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  runner.cancel();
  await running;
  assert.equal((await adapter.getTask('task_runner_cancel'))?.status, 'cancelled');
});
