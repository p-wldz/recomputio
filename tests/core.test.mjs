import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEngine, createPipeline, jsonStorage, memoryStorage } from '../dist/index.js';

function setup(storage, calls) {
  const p = createPipeline('news');
  const sources = p.input('sources', ['']);

  const en = p.task({
    id: 'en',
    dependencies: { sources },
    execute: ({ sources }) => {
      calls.push('en');
      return { content: sources.join(' '), title: 'title' };
    },
  });

  const translate = (lang) =>
    p.task({
      id: lang,
      dependencies: { en },
      execute: ({ en }) => {
        calls.push(lang);
        return { ...en, content: `${lang} ${en.content}` };
      },
    });

  const pl = translate('pl');
  const de = translate('de');

  const tags = (lang, article) =>
    p.task({
      id: `tags:${lang}`,
      dependencies: { content: article.select((value) => value.content) },
      execute: async ({ content }, ctx) => {
        calls.push(`tags:${lang}`);
        await ctx.setActivity('Extracting tags');
        return content.split(' ');
      },
    });

  const news = p.build({
    inputs: { sources },
    outputs: { en, pl, de, plTags: tags('pl', pl), deTags: tags('de', de) },
  });

  return createEngine({ storage, pipelines: { news } });
}

for (const kind of ['memory', 'json']) {
  test(`${kind}: persistence, lineage, refresh and selective regeneration`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'recomputio-'));
    try {
      const storage = kind === 'json' ? jsonStorage(dir) : memoryStorage();
      const calls = [];
      let engine = setup(storage, calls);
      const flow = await engine.pipelines.news.create({ inputs: { sources: ['hello'] } });
      await flow.refresh();
      assert.equal(calls.length, 5);
      const tags = await flow.requireExecution('plTags');
      assert.ok(tags.dependencies.content);
      calls.length = 0;
      engine = setup(kind === 'json' ? jsonStorage(dir) : storage, calls);
      const loaded = await engine.loadByExecution(tags.id);
      assert.deepEqual(await loaded.get('plTags'), ['pl', 'hello']);
      await loaded.refresh();
      assert.deepEqual(calls, []);
      await loaded.regenerate('pl', { cascade: true });
      assert.deepEqual(calls, ['pl']); // Identical output stops propagation.
      calls.length = 0;
      await loaded.setInputs({ sources: ['changed'] });
      const states = [];
      const run = await loaded.refresh({ onStatus: (state) => states.push(state) });
      assert.equal(calls.length, 5);
      assert.ok(states.some((state) => state.tasks.some((t) => t.activity === 'Extracting tags')));
      assert.equal((await engine.loadRun(run.id)).status, 'completed');
      assert.equal((await loaded.getHistory('plTags')).length, 2);
      assert.equal((await engine.loadByExecution(tags.id)).id, flow.id);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
test('rejects non-JSON input', async () => {
  const engine = setup(memoryStorage(), []);
  await assert.rejects(
    engine.pipelines.news.create({ inputs: { sources: [undefined] } }),
    /JSON-compatible/,
  );
});

test('freshness, planning and historical execution lookup', async () => {
  const calls = [];
  const engine = setup(memoryStorage(), calls);
  const flow = await engine.pipelines.news.create({ inputs: { sources: ['before'] } });

  await assert.rejects(flow.requireResults(), /Missing or stale/);
  const run = await flow.refresh();
  const oldTags = await flow.requireExecution('plTags');
  const oldGerman = await flow.requireExecution('deTags');

  assert.equal((await engine.loadByRun(run.id)).id, flow.id);
  assert.ok(run.startedAt && run.finishedAt);
  assert.ok(run.tasks.every((task) => task.waitingFor.length === 0));
  assert.deepEqual((await flow.requireResults()).plTags, ['pl', 'before']);

  calls.length = 0;
  await flow.setInputs({ sources: ['after'] });
  const plan = await flow.plan();

  assert.equal(plan.find((task) => task.taskKey === 'en').status, 'stale');
  assert.equal(plan.find((task) => task.taskKey === 'pl').status, 'conditional');
  assert.equal(await flow.getFresh('plTags'), undefined);
  assert.deepEqual(await flow.get('plTags'), ['pl', 'before']);
  await assert.rejects(flow.regenerate('pl', { cascade: true }), /refresh first/);
  assert.equal(calls.length, 0);

  await flow.refresh();
  assert.deepEqual(await flow.getFresh('plTags'), ['pl', 'after']);
  assert.deepEqual((await flow.getExecution('plTags', oldTags.id)).output, ['pl', 'before']);
  assert.equal(await flow.getExecution('plTags', oldGerman.id), undefined);
});

test('rejects foreign references and projected outputs', () => {
  const a = createPipeline('a');
  const b = createPipeline('b');
  const input = a.input('input', 0);

  assert.throws(
    () => b.task({ id: 'bad', dependencies: { input }, execute: ({ input }) => input }),
    /Foreign dependency/,
  );

  const result = a.task({ id: 'result', dependencies: { input }, execute: ({ input }) => input });
  assert.throws(
    () => a.build({ inputs: { input }, outputs: { result: result.select(String) } }),
    /Invalid output/,
  );
});
