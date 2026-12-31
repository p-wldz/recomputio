import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definePipeline, input, createContainer, jsonStorage } from '../dist/index.js';

function definition() {
  return definePipeline('article', { inputs: { text: input(), title: input('Title') } })
    .task('article', {
      dependencies: ['text', 'title'],
      execute: ({ text, title }) => ({ text, title }),
    })
    .task('tags', {
      dependencies: (refs) => ({ text: refs.article.select((a) => a.text) }),
      execute: ({ text }) => text.split(' '),
    })
    .output(({ article, tags }) => ({ title: article.title, tags }))
    .build();
}

test('standalone, defaults, custom output, business key and field cutoff', async () => {
  const pipeline = definition();
  const first = await pipeline.runDetailed({ text: 'hello world' }, { key: 'a' });
  assert.deepEqual(first.results, { title: 'Title', tags: ['hello', 'world'] });
  assert.equal(first.stats.executed, 2);
  const second = await pipeline.runDetailed({ text: 'hello world', title: 'New' }, { key: 'a' });
  assert.equal(second.flowId, first.flowId);
  assert.deepEqual(second.stats, { executed: 1, reused: 1 });
  const flow = await pipeline.loadByKey('a');
  assert.deepEqual(await flow.getOutput(), second.results);
  await flow.setInputs({ text: 'changed' });
  await assert.rejects(flow.getOutput(), /Missing or stale/);
  await assert.rejects(pipeline.run({}), /Missing input/);
  await assert.rejects(pipeline.run({ text: 'ok', unknown: 1 }), /Unknown input/);
});

test('planning hypothetical inputs does not persist or execute work', async () => {
  const pipeline = definition();
  const first = await pipeline.runDetailed({ text: 'before' }, { key: 'plan' });
  const flow = await pipeline.load(first.flowId);

  const currentPlan = await flow.plan();
  assert.equal(
    currentPlan.every((task) => task.work === 'reuse'),
    true,
  );

  const plan = await flow.plan({ inputs: { text: 'after' } });

  assert.equal(plan.find((task) => task.taskKey === 'article').status, 'stale');
  assert.equal(plan.find((task) => task.taskKey === 'article').work, 'execute');
  assert.equal(plan.find((task) => task.taskKey === 'tags').status, 'conditional');
  assert.equal(plan.find((task) => task.taskKey === 'tags').work, 'conditional');
  assert.deepEqual(await flow.getOutput(), { title: 'Title', tags: ['before'] });
  assert.equal((await flow.getStatus()).id, first.runId);
  await assert.rejects(flow.plan({ inputs: { unknown: 'value' } }), /Unknown input/);
});

test('regeneration planning scopes work without mutating the flow', async () => {
  const pipeline = definition();
  const first = await pipeline.runDetailed({ text: 'before' }, { key: 'scope' });
  const flow = await pipeline.load(first.flowId);

  const scoped = await flow.plan({ from: 'article', cascade: true });

  assert.equal(scoped.find((task) => task.taskKey === 'article').status, 'forced');
  assert.equal(scoped.find((task) => task.taskKey === 'article').work, 'execute');
  assert.deepEqual(scoped.find((task) => task.taskKey === 'tags').waitingFor, ['article']);
  assert.equal(scoped.find((task) => task.taskKey === 'tags').status, 'conditional');
  assert.equal((await flow.getStatus()).id, first.runId);

  await flow.setInputs({ text: 'after' });
  const blocked = await flow.plan({ from: 'tags' });

  assert.equal(blocked.find((task) => task.taskKey === 'article').status, 'outside');
  assert.equal(blocked.find((task) => task.taskKey === 'article').work, 'outside');
  assert.equal(blocked.find((task) => task.taskKey === 'tags').status, 'blocked');
  assert.equal(blocked.find((task) => task.taskKey === 'tags').work, 'blocked');
  assert.deepEqual(blocked.find((task) => task.taskKey === 'tags').waitingFor, ['article']);
  await assert.rejects(flow.plan({ from: 'unknown' }), /Unknown output/);
});

test('filtered plans isolate requested outputs and report stale dependencies', async () => {
  const pipeline = definePipeline('filtered-plan', { inputs: { text: input('') } })
    .task('summary', { dependencies: ['text'], execute: ({ text }) => text.toUpperCase() })
    .task('words', { dependencies: ['summary'], execute: ({ summary }) => summary.split(' ') })
    .task('audit', { dependencies: ['text'], execute: ({ text }) => text.length })
    .build();
  const result = await pipeline.runDetailed({ text: 'before' });
  const flow = await pipeline.load(result.flowId);

  await flow.setInputs({ text: 'after' });
  const selected = await flow.plan({ only: ['words', 'audit'] });

  assert.deepEqual(
    selected.map(({ taskKey, status, work, waitingFor }) => ({
      taskKey,
      status,
      work,
      waitingFor,
    })),
    [
      { taskKey: 'summary', status: 'outside', work: 'outside', waitingFor: [] },
      { taskKey: 'words', status: 'blocked', work: 'blocked', waitingFor: ['summary'] },
      { taskKey: 'audit', status: 'stale', work: 'execute', waitingFor: [] },
    ],
  );
  assert.equal((await flow.getStatus())?.id, result.runId);
  await assert.rejects(flow.plan({ only: [] }), /must include at least one task/);
  await assert.rejects(flow.plan({ from: 'summary', only: ['words'] }), /cannot be combined/);
  await assert.rejects(flow.plan({ only: ['words'], cascade: true }), /requires from/);
});

test('task progress is persisted and published without becoming activity', async () => {
  const snapshots = [];
  const pipeline = definePipeline('progress')
    .task('count', {
      execute: async (_, ctx) => {
        await ctx.progress.setTotal(2, 'Starting');
        await ctx.progress.increment('Halfway');
        await ctx.progress.increment('Complete');
        return 2;
      },
    })
    .build();
  const unsubscribe = pipeline.onStatus((run) => snapshots.push(run));

  try {
    const result = await pipeline.runDetailed();
    const flow = await pipeline.load(result.flowId);
    const status = await flow.getStatus(result.runId);

    assert.deepEqual(status?.tasks[0]?.progress, {
      completed: 2,
      total: 2,
      message: 'Complete',
    });
    assert.equal(status?.tasks[0]?.activity, undefined);
    assert.ok(
      snapshots.some(
        (run) =>
          run.tasks[0]?.progress?.completed === 1 && run.tasks[0]?.progress?.message === 'Halfway',
      ),
    );
  } finally {
    unsubscribe();
  }

  const invalid = definePipeline('invalid-progress')
    .task('count', {
      execute: (_, ctx) => ctx.progress.increment(),
    })
    .build();
  await assert.rejects(invalid.run(), /Progress total is not set/);
  assert.throws(
    () =>
      definePipeline('invalid-progress-total').task('count', {
        progress: { total: 0 },
        execute: () => 1,
      }),
    /Invalid progress total/,
  );
});

test('task completion settles incomplete declared progress across a run', async () => {
  const pipeline = definePipeline('progress-completion')
    .task('download', {
      progress: { total: 3 },
      execute: async (_, ctx) => {
        await ctx.progress.increment('Downloaded batch', 2);
        return 'downloaded';
      },
    })
    .task('process', {
      dependencies: ['download'],
      progress: { total: 4 },
      execute: async (_, ctx) => {
        await ctx.progress.increment('Processed batch', 3);
        return 'processed';
      },
    })
    .task('save', { dependencies: ['process'], execute: () => 'saved' })
    .build();

  const result = await pipeline.runDetailed();
  const status = await (await pipeline.load(result.flowId)).getStatus(result.runId);

  assert.deepEqual(
    status?.tasks.map((task) => task.progress),
    [
      { completed: 3, total: 3, message: 'Downloaded batch' },
      { completed: 4, total: 4, message: 'Processed batch' },
      undefined,
    ],
  );
  assert.deepEqual(status?.progress, { completed: 8, total: 8 });

  const invalid = definePipeline('invalid-progress-increment')
    .task('count', {
      progress: { total: 1 },
      execute: (_, ctx) => ctx.progress.increment('No work completed', 0),
    })
    .build();
  await assert.rejects(invalid.run(), /Invalid progress increment: 0/);
});

test('failed tasks retain partial progress', async () => {
  const updates = [];
  const pipeline = definePipeline('failed-progress')
    .task('download', {
      progress: { total: 3 },
      execute: async (_, ctx) => {
        await ctx.progress.increment('Downloaded batch', 2);
        throw new Error('Download failed');
      },
    })
    .build();

  await assert.rejects(
    pipeline.runDetailed(undefined, { onStatus: (run) => updates.push(run) }),
    /Download failed/,
  );

  const failed = updates.at(-1);
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.tasks[0]?.status, 'failed');
  assert.deepEqual(failed?.tasks[0]?.progress, {
    completed: 2,
    total: 3,
    message: 'Downloaded batch',
  });
  assert.deepEqual(failed?.progress, { completed: 2, total: 3 });
});

test('task progress survives a JSON storage reload', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'recomputio-progress-'));
  const createProgressPipeline = (storage) =>
    definePipeline('json-progress', { storage })
      .task('count', {
        progress: { total: 1 },
        execute: async (_, ctx) => {
          await ctx.reportProgress({ completed: 0, total: 1, message: 'Saved' });
          await ctx.progress.increment();
          return 1;
        },
      })
      .build();

  try {
    const first = createProgressPipeline(jsonStorage(directory));
    const result = await first.runDetailed();
    const restored = createProgressPipeline(jsonStorage(directory));
    const flow = await restored.loadByRun(result.runId);

    assert.deepEqual((await flow.getStatus(result.runId))?.tasks[0]?.progress, {
      completed: 1,
      total: 1,
      message: 'Saved',
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('run progress sums declared totals and default task weights', async () => {
  const updates = [];
  const pipeline = definePipeline('aggregate-progress')
    .task('download', {
      progress: { total: 3 },
      execute: async (_, ctx) => {
        for (const file of ['a', 'b', 'c']) {
          await ctx.progress.increment(`Downloaded ${file}`);
        }
        return 'downloaded';
      },
    })
    .task('process', {
      dependencies: ['download'],
      progress: { total: 4 },
      execute: async (_, ctx) => {
        for (const record of [1, 2, 3, 4]) {
          await ctx.progress.increment(`Processed ${record}`);
        }
        return 'processed';
      },
    })
    .task('save', { dependencies: ['process'], execute: () => 'saved' })
    .build();

  const result = await pipeline.runDetailed(undefined, { onStatus: (run) => updates.push(run) });
  const run = await (await pipeline.load(result.flowId)).getStatus(result.runId);

  assert.deepEqual(run?.progress, { completed: 8, total: 8 });
  assert.ok(
    updates.some((update) => update.progress.total === 8 && update.progress.completed === 0),
  );

  const partial = await (await pipeline.load(result.flowId)).regenerate('process');
  assert.deepEqual(partial.progress, { completed: 4, total: 4 });
});

test('container lifecycle, isolated standalone runtime and registry lookup', async () => {
  const pipeline = definition();
  const a = createContainer({ pipelines: { pipeline } });
  const b = createContainer({ pipelines: { pipeline } });
  const statuses = [];
  const unsubscribe = a.onStatus((event) => statuses.push(event));
  const result = await a.pipelines.pipeline.runDetailed({ text: 'hello' });
  const flow = await a.loadByRun(result.runId);
  assert.equal(flow.id, result.flowId);
  const execution = await flow.requireExecution('tags');
  assert.equal((await a.loadByExecution(execution.id)).id, flow.id);
  assert.ok(statuses.some(({ run }) => run.status === 'completed'));
  unsubscribe();
  await a.stop();
  await assert.rejects(flow.refresh(), /stopped/);
  await assert.rejects(a.pipelines.pipeline.run({ text: 'new' }), /stopped/);
  await pipeline.run({ text: 'standalone' });
  await b.pipelines.pipeline.run({ text: 'other' });
  a.start();
  await flow.refresh();
  await a.dispose();
  assert.throws(() => a.start(), /disposed/);
});

test('cancel active task, do not commit its result or start descendants', async () => {
  let childCalls = 0;
  let started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const pipeline = definePipeline('cancel')
    .task('slow', {
      execute: async (_, ctx) => {
        started();
        await new Promise((resolve, reject) => {
          if (ctx.signal.aborted) {
            reject(ctx.signal.reason);
          } else {
            ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
          }
        });
        return 1;
      },
    })
    .task('child', { dependencies: ['slow'], execute: () => ++childCalls })
    .build();
  const container = createContainer({ pipelines: { pipeline } });
  const flow = await container.pipelines.pipeline.create();
  const run = flow.refresh();
  const rejected = assert.rejects(run);
  await ready;
  await container.stop({ strategy: 'cancel' });
  await rejected;
  assert.equal((await flow.getStatus()).status, 'cancelled');
  assert.equal(await flow.get('slow'), undefined);
  assert.equal(childCalls, 0);
});

test('immutable fluent branches and duplicate node checks', async () => {
  const base = definePipeline('base').task('first', { execute: () => 1 });
  const left = base
    .task('left', { dependencies: ['first'], execute: ({ first }) => first + 1 })
    .build();
  const right = base
    .task('right', { dependencies: ['first'], execute: ({ first }) => first + 2 })
    .build();
  assert.deepEqual(await left.run(), { first: 1, left: 2 });
  assert.deepEqual(await right.run(), { first: 1, right: 3 });
  assert.throws(() => base.task('first', { execute: () => 1 }), /Duplicate/);
});

test('explicit-start container rejects work before leader acquisition', async () => {
  const pipeline = definition();
  const worker = createContainer({ pipelines: { pipeline }, autoStart: false });
  await assert.rejects(worker.pipelines.pipeline.run({ text: 'before election' }), /idle/);
  worker.start();
  await worker.pipelines.pipeline.run({ text: 'leader' });
  await worker.stop();
  await assert.rejects(worker.pipelines.pipeline.run({ text: 'after revocation' }), /stopped/);
});
