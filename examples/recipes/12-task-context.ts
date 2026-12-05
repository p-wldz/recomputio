import { definePipeline, input } from '../../src/index.js';

const summary = definePipeline('task-context', {
  inputs: { text: input<string>() },
})
  .task('summary', {
    dependencies: ['text'],
    execute: async ({ text }, ctx) => {
      // IDs correlate logs with this durable flow, this run, and this task attempt.
      console.log('Context IDs created:', Boolean(ctx.flowId && ctx.runId && ctx.executionId));

      await ctx.setActivity('Normalizing text');
      return ctx.step('Counting words', () => text.trim().split(/\s+/).length);
    },
  })
  .output(({ summary }) => ({ wordCount: summary }))
  .build();

const unsubscribe = summary.onStatus((run) => {
  const task = run.tasks[0];
  if (task?.status === 'running' && task.activity) {
    console.log('Live status:', task.activity);
  }
});

try {
  const result = await summary.run({ text: 'Recomputio keeps work incremental' });
  console.log(result);
} finally {
  unsubscribe();
}

// Expected output includes:
// Context IDs created: true
// Live status: Normalizing text
// Live status: Counting words
// { wordCount: 4 }
