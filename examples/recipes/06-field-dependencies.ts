import { definePipeline, input } from '../../src/index.js';

const pipeline = definePipeline('article', {
  inputs: { title: input<string>(), content: input<string>() },
})
  .task('article', {
    dependencies: ['title', 'content'],
    execute: ({ title, content }) => ({ title, content }),
  })
  .task('tags', {
    // Only the projected content participates in the tags fingerprint.
    dependencies: (refs) => ({ content: refs.article.select((article) => article.content) }),
    execute: ({ content }) => content.split(' '),
  })
  .build();

await pipeline.run({ title: 'Before', content: 'Same content' }, { key: 'a' });
const next = await pipeline.runDetailed({ title: 'After', content: 'Same content' }, { key: 'a' });
console.log(next.stats); // One executed, one reused.
