import assert from 'node:assert/strict';

import { definePipeline, input } from '../../src/index.js';

const report = definePipeline('filtered-plan', { inputs: { text: input<string>() } })
  .task('summary', { dependencies: ['text'], execute: ({ text }) => text.toUpperCase() })
  .task('words', { dependencies: ['summary'], execute: ({ summary }) => summary.split(' ') })
  .task('audit', { dependencies: ['text'], execute: ({ text }) => text.length })
  .build();

const first = await report.runDetailed({ text: 'before' });
const flow = await report.load(first.flowId);
await flow.setInputs({ text: 'after' });

// Inspect two UI outputs without accidentally scheduling their dependencies.
const plan = await flow.plan({ only: ['words', 'audit'] });
assert.equal(plan.find((task) => task.taskKey === 'words')?.status, 'blocked');
assert.equal(plan.find((task) => task.taskKey === 'audit')?.status, 'stale');
assert.equal((await flow.getStatus())?.id, first.runId);

console.table(plan);
