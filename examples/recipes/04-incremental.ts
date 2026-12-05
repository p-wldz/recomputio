import { definePipeline, input } from '../../src/index.js';

let calls = 0;
const text = definePipeline('text', { inputs: { value: input<string>() } })
  .task('normalized', {
    dependencies: ['value'],
    execute: ({ value }) => value.trim(),
  })
  .task('summary', {
    dependencies: ['normalized'],
    execute: ({ normalized }) => {
      calls++;
      return normalized.toUpperCase();
    },
  })
  .build();

// A business key identifies the same durable flow across multiple runs.
for (const value of ['hello', 'hello', ' hello ', 'changed']) {
  const result = await text.runDetailed({ value }, { key: 'document-1' });
  console.log(value, result.stats, `Total summary calls: ${calls}`);
}
