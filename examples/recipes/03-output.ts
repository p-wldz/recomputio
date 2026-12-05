import { definePipeline, input } from '../../src/index.js';

const text = definePipeline('text', { inputs: { text: input<string>() } })
  .task('clean', {
    dependencies: ['text'],
    execute: ({ text }) => text.trim(),
  })
  .task('uppercase', {
    dependencies: ['clean'],
    execute: ({ clean }) => clean.toUpperCase(),
  })
  // The returned object is inferred; intermediate results remain available in history.
  .output(({ uppercase }) => ({ message: uppercase, length: uppercase.length }))
  .build();

console.log(await text.run({ text: ' Hello world ' }));
