import { createEngine, createPipeline, jsonStorage } from '../src/index.js';

// Deterministic stand-ins for paid AI calls. Replace these functions with your SDK.
const p = createPipeline('news');
const sources = p.input('sources', [{ title: '', content: '' }]);

const englishNews = p.task({
  id: 'news:en',
  dependencies: { sources },
  execute: async ({ sources }) => ({
    title: sources[0]?.title ?? '',
    content: sources.map((source) => source.content).join('\n'),
  }),
});

function translation(language: string) {
  return p.task({
    id: `news:${language}`,
    dependencies: { article: englishNews },
    execute: async ({ article }, ctx) =>
      ctx.step(`Translate to ${language}`, () => ({
        ...article,
        content: `[${language}] ${article.content}`,
      })),
  });
}

function tags(language: string, article: typeof englishNews) {
  return p.task({
    id: `tags:${language}`,
    dependencies: { content: article.select((value) => value.content) },
    execute: ({ content }) => content.split(/\s+/).slice(0, 3),
  });
}

const polishNews = translation('pl');
const germanNews = translation('de');
const spanishNews = translation('es');

export const newsPipeline = p.build({
  inputs: { sources },
  outputs: {
    englishNews,
    polishNews,
    germanNews,
    spanishNews,
    englishTags: tags('en', englishNews),
    polishTags: tags('pl', polishNews),
    germanTags: tags('de', germanNews),
    spanishTags: tags('es', spanishNews),
  },
});

export async function demo() {
  const engine = createEngine({
    storage: jsonStorage('./.recomputio'),
    pipelines: { news: newsPipeline },
  });
  const flow = await engine.pipelines.news.create({
    inputs: { sources: [{ title: 'Example', content: 'New research published' }] },
  });

  await flow.refresh({
    onStatus: (run) =>
      console.log(run.tasks.map((task) => `${task.name}: ${task.status}`).join(', ')),
  });

  const generation = await flow.requireExecution('polishTags');
  const restored = await engine.pipelines.news.loadByExecution(generation.id);

  await restored.regenerate('polishNews', { cascade: true });
  return restored.get('polishTags');
}
