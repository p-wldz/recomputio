import { setTimeout as delay } from 'node:timers/promises';
import { createContainer, definePipeline } from '../../src/index.js';

const pipeline = definePipeline('work')
  .task('slow', {
    execute: async (_, ctx) => {
      // Cancellation is cooperative: pass the supplied signal into your SDK or timer.
      await delay(5000, undefined, { signal: ctx.signal });
      return 'done';
    },
  })
  .build();
const container = createContainer({ pipelines: { pipeline } });
const flow = await container.pipelines.pipeline.create();
let stop: Promise<void> | undefined;
const result = flow.refresh({
  onStatus: (run) => {
    if (!stop && run.tasks.some((task) => task.status === 'running')) {
      stop = container.stop({ strategy: 'cancel' });
    }
  },
});
try {
  await result;
} catch {
  console.log('Run status:', (await flow.getStatus())?.status);
}
await stop;
