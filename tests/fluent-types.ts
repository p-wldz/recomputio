import { createContainer, definePipeline, input, type PlanWork } from '../src/index.js';

const news = definePipeline('news', {
  inputs: { sources: input<string[]>(), language: input('en') },
})
  .task('article', {
    dependencies: ['sources', 'language'],
    execute: async ({ sources, language }) => ({ title: language, content: sources.join(' ') }),
  })
  .task('tags', {
    dependencies: (refs) => ({ content: refs.article.select((article) => article.content) }),
    execute: ({ content }) => content.split(' '),
  })
  .output(({ article, tags }) => ({ title: article.title, keywords: tags }))
  .build();

const hello = definePipeline('hello')
  .task('message', { execute: () => 'hello' })
  .output(({ message }) => message)
  .build();
const container = createContainer({ pipelines: { news, hello } });

export async function verify() {
  const handle = await news.startRun({ sources: ['a'] });
  const mapped: { title: string; keywords: string[] } = await handle.wait();
  const boundHandle = await container.pipelines.hello.startRun();
  const greeting: string = await boundHandle.wait();
  // @ts-expect-error startRun preserves required inputs.
  await news.startRun();
  // @ts-expect-error startRun rejects incorrect input types.
  await news.startRun({ sources: 1 });
  // @ts-expect-error Mapped output is not the task result map.
  const incorrect: { article: string } = await handle.wait();
  // @ts-expect-error A watch signal must be an AbortSignal.
  handle.watch({ signal: 'abort' });
  const value: { title: string; keywords: string[] } = await news.run({ sources: ['a'] });
  const text: string = await container.pipelines.hello.run();
  const flow = await container.pipelines.news.create({ sources: [] });
  const unsubscribe = flow.onStatus(
    (run) => {
      console.log(run.progress.completed);
    },
    { runId: handle.runId },
  );
  unsubscribe();
  // @ts-expect-error Run IDs are strings, not task references or numeric IDs.
  flow.watch(123);
  // @ts-expect-error Scope IDs must be strings.
  flow.onStatus(() => {}, { runId: 123 });
  const tags: string[] | undefined = await flow.get('tags');
  const output: typeof value = await flow.getOutput();
  const plan = await flow.plan({ inputs: { sources: ['next'] }, from: 'article', cascade: true });
  await flow.plan({ only: ['article'] });
  const status: 'current' | 'missing' | 'stale' | 'conditional' | 'forced' | 'blocked' | 'outside' =
    plan[0]!.status;
  const work: PlanWork = plan[0]!.work;
  // @ts-expect-error Plan work is a closed public union.
  const invalidWork: PlanWork = 'unknown';
  // @ts-expect-error Required input.
  await news.run();
  // @ts-expect-error Wrong input.
  await news.run({ sources: 1 });
  // @ts-expect-error Unknown dependency.
  definePipeline('bad').task('x', { dependencies: ['missing'], execute: () => 1 });
  // @ts-expect-error Unknown result key.
  await flow.get('keywords');
  // @ts-expect-error Wrong hypothetical input type.
  await flow.plan({ inputs: { sources: 'next' } });
  // @ts-expect-error Unknown regeneration target.
  await flow.plan({ from: 'unknown' });
  // @ts-expect-error Unknown selected output.
  await flow.plan({ only: ['unknown'] });
  definePipeline('progress').task('count', {
    progress: { total: 2 },
    execute: async (_, ctx) => {
      await ctx.progress.increment('Halfway');
      await ctx.progress.increment('Finished batch', 1);
      // @ts-expect-error Progress totals must be numeric.
      await ctx.progress.setTotal('2');
      // @ts-expect-error Progress messages must be strings.
      await ctx.progress.increment(1);
      // @ts-expect-error Progress increments must be numeric.
      await ctx.progress.increment('Wrong amount', '1');
      return 2;
    },
  });
  // @ts-expect-error Progress totals must be numeric.
  definePipeline('bad-progress').task('count', { progress: { total: '2' }, execute: () => 1 });
  // @ts-expect-error Async output mappers are unsupported.
  definePipeline('bad').output(async () => 1);
  return { value, text, tags, output, status, work, invalidWork, mapped, greeting, incorrect };
}

export async function verifyRegistry(id: string) {
  const flow = await container.loadByExecution(id);
  if (flow.pipelineId === 'hello') {
    const output: string = await flow.getOutput();
    return output;
  }
  const output: { title: string; keywords: string[] } = await flow.getOutput();
  return output;
}
