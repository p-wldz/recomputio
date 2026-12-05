import { createContainer, definePipeline } from '../../src/index.js';

const job = definePipeline('job')
  .task('result', { execute: () => 'processed' })
  .build();
const worker = createContainer({ pipelines: { job }, autoStart: false });

// Simulate external leader-election callbacks. This is not a distributed lock.
const onElected = () => worker.start();
const onRevoked = () => worker.stop({ strategy: 'cancel' });

onElected();
console.log(await worker.pipelines.job.run());
await onRevoked();
console.log('Worker revoked:', worker.status);
