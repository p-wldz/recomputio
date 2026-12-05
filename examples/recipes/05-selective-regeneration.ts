import { definePipeline } from '../../src/index.js';

let revision = 0;
const pipeline = definePipeline('news')
  .task('article', { execute: () => 'Example article' })
  .task('polish', {
    dependencies: ['article'],
    execute: ({ article }) => `[PL ${++revision}] ${article}`,
  })
  .task('tags', {
    dependencies: ['polish'],
    execute: ({ polish }) => polish.split(' '),
  })
  .task('german', {
    dependencies: ['article'],
    execute: ({ article }) => `[DE] ${article}`,
  })
  .build();

const { flowId } = await pipeline.runDetailed();
const flow = await pipeline.load(flowId);
const german = await flow.requireExecution('german');

// Force the Polish task; only its changed descendants need recomputation.
await flow.regenerate('polish', { cascade: true });
console.log(await flow.getOutput());
console.log(
  'German execution unchanged:',
  german.id === (await flow.requireExecution('german')).id,
);
