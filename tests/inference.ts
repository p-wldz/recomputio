import { createEngine, createPipeline, memoryStorage } from '../src/index.js';
import { newsPipeline } from '../examples/news.js';

const p = createPipeline('video');
const count = p.input('count', 0);
const score = p.task({
  id: 'score',
  dependencies: { count },
  execute: ({ count }) => count + 1,
});

const video = p.build({ inputs: { count }, outputs: { score } });
const engine = createEngine({
  storage: memoryStorage(),
  pipelines: { news: newsPipeline, video },
});

// This file is checked by tsc, never executed against real providers.
export async function assertTypes(id: string) {
  const flow = await engine.pipelines.news.loadByExecution(id);
  const tags: string[] | undefined = await flow.get('polishTags');
  const article: { title: string; content: string; } | undefined = await flow.get('polishNews');
  const complete = await flow.requireResults();
  const completeTags: string[] = complete.polishTags;
  const historical = await flow.getExecution('polishTags', id);
  const historicalTags: string[] | undefined = historical?.output;

  // @ts-expect-error Unknown task.
  await flow.regenerate('unknown');

  // @ts-expect-error Wrong input type.
  await flow.setInputs({ sources: 123 });

  // @ts-expect-error Wrong output type.
  const wrong: number = await flow.get('polishTags');

  // @ts-expect-error Invalid historical result key.
  await flow.getExecution('unknown', id);

  const dynamic = await engine.loadByExecution(id);

  if (dynamic.pipelineId === 'video') {
    const result: number | undefined = await dynamic.get('score');
    return result;
  }

  return { tags, article, wrong, completeTags, historicalTags };
}
