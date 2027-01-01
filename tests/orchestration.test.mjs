import assert from 'node:assert/strict';
import test from 'node:test';

import { SequentialRunner, memoryOrchestrationAdapter } from '../dist/index.js';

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
