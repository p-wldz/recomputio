import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SequentialRunner, sqliteOrchestrationAdapter } from '../../src/index.js';

const directory = await mkdtemp(join(tmpdir(), 'recomputio-example-'));
const filename = join(directory, 'orchestration.sqlite');
const sqliteClient = (database: DatabaseSync) => ({
  async exec(sql: string) {
    database.exec(sql);
  },
  async run(sql: string, parameters: readonly SQLInputValue[] = []) {
    database.prepare(sql).run(...parameters);
  },
  async get<T>(sql: string, parameters: readonly SQLInputValue[] = []) {
    return database.prepare(sql).get(...parameters) as T | undefined;
  },
  async all<T>(sql: string, parameters: readonly SQLInputValue[] = []) {
    return database.prepare(sql).all(...parameters) as T[];
  },
  async transaction<T>(operation: () => Promise<T>) {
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
});

const database = new DatabaseSync(filename);

try {
  const adapter = sqliteOrchestrationAdapter(sqliteClient(database));
  const job = await adapter.createJob({ id: 'sqlite-example' });
  await adapter.createTasks(job.id, [
    { id: 'read', key: 'read' },
    { id: 'summarize', key: 'summarize', dependsOn: ['read'] },
  ]);

  await new SequentialRunner(adapter).run({
    read: () => ['first', 'second'],
    summarize: ({ task }) => ({ dependencyCount: task.dependsOn.length }),
  });

  database.close();
  const restartedDatabase = new DatabaseSync(filename);
  try {
    const restarted = sqliteOrchestrationAdapter(sqliteClient(restartedDatabase));
    assert.equal((await restarted.getJob(job.id))?.status, 'completed');
    assert.equal((await restarted.getTask('summarize'))?.status, 'completed');
    assert.ok(
      (await restarted.listEvents(job.id)).some((event) => event.type === 'task.completed'),
    );
    console.log('SQLite orchestration persisted task state and durable events across reopen.');
  } finally {
    restartedDatabase.close();
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
