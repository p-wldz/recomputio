import test from 'node:test';
import assert from 'node:assert/strict';
import { definePipeline, input, createContainer } from '../dist/index.js';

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

  const plan = await flow.plan({ inputs: { text: 'after' } });

  assert.equal(plan.find((task) => task.taskKey === 'article').status, 'stale');
  assert.equal(plan.find((task) => task.taskKey === 'tags').status, 'conditional');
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
  assert.deepEqual(scoped.find((task) => task.taskKey === 'tags').waitingFor, ['article']);
  assert.equal(scoped.find((task) => task.taskKey === 'tags').status, 'conditional');
  assert.equal((await flow.getStatus()).id, first.runId);

  await flow.setInputs({ text: 'after' });
  const blocked = await flow.plan({ from: 'tags' });

  assert.equal(blocked.find((task) => task.taskKey === 'article').status, 'outside');
  assert.equal(blocked.find((task) => task.taskKey === 'tags').status, 'blocked');
  assert.deepEqual(blocked.find((task) => task.taskKey === 'tags').waitingFor, ['article']);
  await assert.rejects(flow.plan({ from: 'unknown' }), /Unknown output/);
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
