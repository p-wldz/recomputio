import assert from 'node:assert/strict';

import { definePipeline } from '../../src/index.js';

const pipeline = definePipeline('progress')
  .task('count', {
    progress: { total: 3 },
    execute: async (_, ctx) => {
      const records = [1, 2, 3];
      let total = 0;
      for (const record of records.slice(0, 2)) {
        total += record;
      }
      await ctx.progress.increment('Counted the first batch', 2);

      for (const record of records.slice(2)) {
        total += record;
        await ctx.progress.increment(`Counted ${record}`);
      }
      return total;
    },
  })
  .build();

const updates: string[] = [];
const unsubscribe = pipeline.onStatus((run) => {
  const progress = run.tasks[0]?.progress;
  if (progress?.message) {
    updates.push(`${progress.completed}/${progress.total}: ${progress.message}`);
  }
});

try {
  const result = await pipeline.run();
  assert.deepEqual(result, { count: 6 });
  assert.ok(updates.includes('3/3: Counted 3'));
} finally {
  unsubscribe();
}

console.log(updates);
