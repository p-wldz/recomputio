import { definePipeline, input } from '../../src/index.js';

// Required inputs have no placeholder. Defaults are real values, not type hints.
const greeting = definePipeline('greeting', {
  inputs: { name: input<string>(), prefix: input('Hello') },
})
  .task('message', {
    dependencies: ['name', 'prefix'],
    execute: ({ name, prefix }) => `${prefix}, ${name}!`,
  })
  .build();

console.log(await greeting.run({ name: 'World' }));
