import assert from 'node:assert/strict';

import { definePipeline, input } from '../../src/index.js';

let calls = 0;
const document = definePipeline('document', { inputs: { text: input<string>() } })
  .task('summary', {
    dependencies: ['text'],
    execute: ({ text }) => {
      calls++;
      return text.toUpperCase();
    },
  })
  .task('words', {
    dependencies: ['summary'],
    execute: ({ summary }) => summary.split(' '),
  })
  .build();

const first = await document.runDetailed({ text: 'before' }, { key: 'draft-1' });
const flow = await document.load(first.flowId);

// Preview an edit without saving it or calling the task again.
const plan = await flow.plan({ inputs: { text: 'after' } });
assert.equal(plan[0]?.status, 'stale');
assert.equal(calls, 1);
assert.deepEqual(await flow.getOutput(), { summary: 'BEFORE', words: ['BEFORE'] });

// Preview the exact scope of a forced regeneration before doing it.
const regeneration = await flow.plan({ from: 'summary', cascade: true });
assert.equal(regeneration[0]?.status, 'forced');
assert.equal(regeneration[1]?.status, 'conditional');
assert.equal(calls, 1);

console.log(plan);
console.log('Selective regeneration plan:', regeneration);
console.log('Saved output remains:', await flow.getOutput());
