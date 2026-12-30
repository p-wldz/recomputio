import test from 'node:test';
import assert from 'node:assert/strict';
import { createContainer, definePipeline, input, memoryStorage } from '../dist/index.js';

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('saved startup, independent scopes, detached observers and inferred mapped wait result', async () => {
  const gate = deferred();
  const pipeline = definePipeline('observe')
    .task('work', {
      execute: async () => {
        await gate.promise;
        return 42;
      },
    })
    .output(({ work }) => ({ answer: work }))
    .build();
  const container = createContainer({ pipelines: { pipeline } });
  const global = [];
  const local = [];
  const unsubscribeGlobal = container.onStatus(({ run }) => global.push(run));
  const unsubscribeLocal = container.pipelines.pipeline.onStatus((run) => local.push(run));
  const handle = await container.pipelines.pipeline.startRun();
  const flow = await container.loadByRun(handle.runId);
  assert.equal(flow.id, handle.flowId);
  assert.equal((await handle.getStatus()).status, 'running');
  const statuses = [];
  const scoped = [];
  const unsubscribe = flow.onStatus((run) => scoped.push(run), { runId: handle.runId });
  const unsubscribeBad = handle.onStatus((run) => {
    run.status = 'failed';
    throw new Error('observer');
  });
  const unsubscribeAsync = handle.onStatus(async () => {
    throw new Error('async observer');
  });
  const watching = (async () => {
    for await (const run of handle.watch()) {
      statuses.push(run);
    }
  })();
  gate.resolve();
  assert.deepEqual(await handle.wait(), { answer: 42 });
  await watching;
  assert.equal(statuses.at(-1).status, 'completed');
  assert.equal(scoped.at(-1).status, 'completed');
  assert.equal(global.at(-1).status, 'completed');
  assert.equal(local.at(-1).status, 'completed');
  unsubscribe();
  unsubscribeBad();
  unsubscribeAsync();
  unsubscribeGlobal();
  unsubscribeLocal();
  const count = scoped.length;
  await flow.refresh();
  assert.equal(scoped.length, count);
  assert.equal((await handle.getStatus()).id, handle.runId);
  await pipeline.run();
  assert.equal(local.at(-1).id, handle.runId);
});

test('watch abort and early return clean up without cancelling work; late watchers finish', async () => {
  const gate = deferred();
  const pipeline = definePipeline('abort-watch')
    .task('work', {
      execute: async () => {
        await gate.promise;
        return 1;
      },
    })
    .build();
  const handle = await pipeline.startRun();
  const controller = new AbortController();
  const watcher = handle.watch({ signal: controller.signal });
  assert.equal((await watcher.next()).value.status, 'running');
  const next = watcher.next();
  controller.abort();
  assert.equal((await next).done, true);
  const early = handle.watch();
  await early.next();
  await early.return();
  assert.equal((await handle.getStatus()).status, 'running');
  gate.resolve();
  await handle.wait();
  const snapshots = [];
  for await (const status of handle.watch()) {
    snapshots.push(status);
  }
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].status, 'completed');
  assert.equal((await handle.watch({ signal: controller.signal }).next()).done, true);
  const flow = await pipeline.load(handle.flowId);
  await assert.rejects(flow.watch('missing').next(), /Run not found/);
});

test('watch reconciles delayed initial storage reads with newer committed updates', async () => {
  const storage = memoryStorage();
  const gate = deferred();
  const readStarted = deferred();
  const releaseRead = deferred();
  let delayRead = false;
  const adapter = {
    ...storage,
    async load(id) {
      const snapshot = await storage.load(id);
      if (delayRead) {
        delayRead = false;
        readStarted.resolve();
        await releaseRead.promise;
      }
      return snapshot;
    },
  };
  const pipeline = definePipeline('race', { storage: adapter })
    .task('work', {
      execute: async () => {
        await gate.promise;
        return 1;
      },
    })
    .build();
  const handle = await pipeline.startRun();
  delayRead = true;
  const watcher = handle.watch();
  const first = watcher.next();
  await readStarted.promise;
  gate.resolve();
  await handle.wait();
  releaseRead.resolve();
  assert.equal((await first).value.status, 'completed');
  assert.equal((await watcher.next()).done, true);
});

test('startup rejects admission and validation errors; wait preserves task and mapper failures', async () => {
  const pipeline = definePipeline('errors', { inputs: { text: input() } })
    .task('work', {
      execute: () => {
        throw new Error('task failed');
      },
    })
    .build();
  await assert.rejects(pipeline.startRun({}), /Missing input/);
  const handle = await pipeline.startRun({ text: 'ok' });
  await assert.rejects(handle.wait(), /task failed/);
  assert.equal((await handle.getStatus()).status, 'failed');
  await pipeline.stop();
  await assert.rejects(pipeline.startRun({ text: 'ok' }), /stopped/);
  const mapped = definePipeline('mapper')
    .task('work', { execute: () => 1 })
    .output(() => {
      throw new Error('mapper failed');
    })
    .build();
  const mapping = await mapped.startRun();
  await assert.rejects(mapping.wait(), /mapper failed/);
  assert.equal((await mapping.getStatus()).status, 'completed');
});

test('a failed initial commit rejects startup without executing tasks', async () => {
  const storage = memoryStorage();
  let calls = 0;
  const pipeline = definePipeline('commit', {
    storage: {
      ...storage,
      async save(record, expected) {
        if (record.runs.length > 0) {
          throw new Error('write failed');
        }
        await storage.save(record, expected);
      },
    },
  })
    .task('work', { execute: () => ++calls })
    .build();
  await assert.rejects(pipeline.startRun(), /write failed/);
  assert.equal(calls, 0);
});

test('cancellation terminates watchers', async () => {
  const entered = deferred();
  const pipeline = definePipeline('cancel-handle')
    .task('work', {
      execute: async (_, ctx) => {
        entered.resolve();
        await new Promise((_, reject) => {
          if (ctx.signal.aborted) {
            reject(ctx.signal.reason);
          } else {
            ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
          }
        });
        return 1;
      },
    })
    .build();
  const handle = await pipeline.startRun();
  await entered.promise;
  const statuses = [];
  const watching = (async () => {
    for await (const status of handle.watch()) {
      statuses.push(status);
    }
  })();
  const rejected = assert.rejects(handle.wait());
  await pipeline.stop({ strategy: 'cancel' });
  await rejected;
  await watching;
  assert.equal(statuses.at(-1).status, 'cancelled');
});

test('flow and run subscriptions exclude unrelated flows and later runs', async () => {
  const pipeline = definePipeline('scopes')
    .task('work', { execute: () => 1 })
    .build();
  const handle = await pipeline.startRun();
  await handle.wait();
  const flow = await pipeline.load(handle.flowId);
  const runs = [];
  const flows = [];
  const stopRun = handle.onStatus((status) => runs.push(status));
  const stopFlow = flow.onStatus((status) => flows.push(status));
  await pipeline.run();
  assert.equal(flows.length, 0);
  await flow.refresh();
  assert.equal(runs.length, 0);
  assert.equal(flows.at(-1).status, 'completed');
  stopRun();
  stopFlow();
});

test('startRun and observers wait for the initial commit, and queued startup waits for its turn', async () => {
  const storage = memoryStorage();
  const saving = deferred();
  const release = deferred();
  let blocked = true;
  const pipeline = definePipeline('saved', {
    storage: {
      ...storage,
      async save(record, expected) {
        if (blocked && record.runs.length > 0) {
          blocked = false;
          saving.resolve();
          await release.promise;
        }
        await storage.save(record, expected);
      },
    },
  })
    .task('work', { execute: () => 1 })
    .build();
  let returned = false;
  const statuses = [];
  pipeline.onStatus((status) => statuses.push(status));
  const first = pipeline.startRun().then((handle) => {
    returned = true;
    return handle;
  });
  await saving.promise;
  assert.equal(returned, false);
  assert.equal(statuses.length, 0);
  const second = pipeline.startRun();
  release.resolve();
  const one = await first;
  const two = await second;
  assert.notEqual(one.runId, two.runId);
  assert.equal((await one.getStatus()).status, 'completed');
  await two.wait();
});
