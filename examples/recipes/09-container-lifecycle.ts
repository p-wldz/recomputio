import { createContainer, definePipeline } from '../../src/index.js';

const hello = definePipeline('hello')
  .task('message', { execute: () => 'hello' })
  .build();
const worker = createContainer({ pipelines: { hello } });

// A leader-election integration can call these methods on acquire/revoke.
worker.start();
console.log(await worker.pipelines.hello.run());
await worker.stop();
console.log('Worker status:', worker.status);

// The standalone binding was not stopped by the container.
console.log(await hello.run());
worker.start();
console.log(await worker.pipelines.hello.run());
await worker.dispose();
