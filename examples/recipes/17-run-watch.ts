import assert from 'node:assert/strict';
import { definePipeline } from '../../src/index.js';

const pipeline = definePipeline('watched')
  .task('answer', { execute: () => 42 })
  .output(({ answer }) => ({ answer }))
  .build();

// The ID is saved before startRun returns; a different handler can load the same flow.
const run = await pipeline.startRun();
const flow = await pipeline.loadByRun(run.runId);
const unsubscribe = flow.onStatus((status) => console.log('Callback:', status.status));
try {
  // Late subscribers also receive the persisted terminal snapshot and finish.
  for await (const status of flow.watch(run.runId)) {
    console.log('Stream:', status.status, status.progress);
  }
  assert.deepEqual(await run.wait(), { answer: 42 });
} finally {
  unsubscribe();
}
