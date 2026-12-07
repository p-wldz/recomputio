import assert from 'node:assert/strict';

import { definePipeline } from '../../src/index.js';

const pipeline = definePipeline('run-progress')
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
  // Tasks without a declared total count as one unit in the run total.
  .task('save', { dependencies: ['process'], execute: () => 'saved' })
  .build();

const result = await pipeline.runDetailed(undefined, {
  onStatus: (run) => console.log(`${run.progress.completed}/${run.progress.total}`),
});
const flow = await pipeline.load(result.flowId);

assert.deepEqual((await flow.getStatus(result.runId))?.progress, { completed: 8, total: 8 });
