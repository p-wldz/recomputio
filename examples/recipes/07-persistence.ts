import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definePipeline, input, jsonStorage } from '../../src/index.js';

const directory = await mkdtemp(join(tmpdir(), 'recomputio-example-'));

function definition() {
  return definePipeline('article', {
    storage: jsonStorage(directory),
    inputs: { text: input<string>() },
  })
    .task('tags', { dependencies: ['text'], execute: ({ text }) => text.split(' ') })
    .build();
}

try {
  const first = definition();
  const { flowId } = await first.runDetailed({ text: 'hello world' });
  const flow = await first.load(flowId);
  const generation = await flow.requireExecution('tags');
  // Rebuild the definition, open the same storage, and recover by an old task execution ID.
  const restored = await definition().loadByExecution(generation.id);
  console.log(await restored.getOutput());
} finally {
  await rm(directory, { recursive: true, force: true });
}
