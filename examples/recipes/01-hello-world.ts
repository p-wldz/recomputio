import { definePipeline } from '../../src/index.js';

// A pipeline with no inputs can run immediately, without a container.
const hello = definePipeline('hello')
  .task('message', { execute: () => 'Hello, world!' })
  .output(({ message }) => message)
  .build();

console.log(await hello.run());
