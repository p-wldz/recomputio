import { setTimeout as delay } from 'node:timers/promises';
import { consoleLogger, definePipeline } from '../../src/index.js';

const pipeline = definePipeline('report')
  .task('data', {
    name: 'Prepare report data',
    execute: async (_, ctx) =>
      ctx.step('Fetch source records', async () => {
        await delay(30);
        return [1, 2, 3];
      }),
  })
  .task('report', {
    dependencies: ['data'],
    execute: ({ data }) => data.reduce((total, item) => total + item, 0),
  })
  .build();

// Subscribe once; the logger prints only changed status lines, not raw inputs/outputs.
const unsubscribe = pipeline.onStatus(consoleLogger());
try {
  console.log(await pipeline.run());
} finally {
  unsubscribe();
}
