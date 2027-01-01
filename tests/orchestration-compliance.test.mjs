import assert from 'node:assert/strict';
import test from 'node:test';

import { DatabaseSync } from 'node:sqlite';

import { memoryOrchestrationAdapter, sqliteOrchestrationAdapter } from '../dist/index.js';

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

async function assertAdapterContract(createAdapter) {
  const adapter = createAdapter();
  const job = await adapter.createJob({ id: `contract-${Math.random()}` });
  const [task] = await adapter.createTasks(job.id, [
    { id: `${job.id}-task`, key: 'work', maxAttempts: 2 },
  ]);

  assert.equal((await adapter.claimNextRunnable())?.id, task.id);
  await adapter.updateHeartbeat(task.id);
  await adapter.recordTaskProgress(task.id, { phase: 'started' });
  assert.deepEqual((await adapter.getTask(task.id))?.progress, { phase: 'started' });

  const failure = {
    attempt: 1,
    message: 'temporary',
    retryable: true,
    occurredAt: new Date().toISOString(),
  };
  await adapter.recordTaskFailure(task.id, failure);
  await adapter.updateTaskStatus(task.id, 'retrying');
  assert.equal((await adapter.getTask(task.id))?.status, 'retrying');
  await adapter.completeTask(task.id, { value: 1 });
  await adapter.completeTask(task.id, { value: 1 });
  assert.deepEqual((await adapter.getTask(task.id))?.result, { value: 1 });
  assert.ok((await adapter.listEvents(job.id)).some((event) => event.type === 'task.failed'));
}

test('memory adapter satisfies the shared orchestration contract', async () => {
  await assertAdapterContract(memoryOrchestrationAdapter);
});

test('SQLite adapter satisfies the shared orchestration contract', async () => {
  const database = new DatabaseSync(':memory:');
  try {
    await assertAdapterContract(() => sqliteOrchestrationAdapter(sqliteClient(database)));
  } finally {
    database.close();
  }
});
