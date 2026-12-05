import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  createContainer,
  definePipeline,
  input,
  jsonStorage,
  memoryStorage,
} from '../src/index.js';
import type { RunRecord } from '../src/index.js';

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const fast = args.includes('--fast');
const persistent = args.includes('--persist') || args.includes('--resume');
const directory = './.recomputio/playground-v2';
const manifest = join(directory, 'demo.json');

let calls = 0;
let translationRevision = 1;
let previous = new Map<string, string>();

type Article = { title: string; content: string };

// The simulated provider functions are shared by tasks, not coupled to the engine.
async function translate(article: Article, language: string) {
  calls++;
  await delay(fast ? 0 : 150);
  const suffix = language === 'pl' ? ` (revision ${translationRevision})` : '';
  return { ...article, content: `[${language}] ${article.content}${suffix}` };
}

async function keywords(content: string) {
  calls++;
  await delay(fast ? 0 : 100);
  return content.split(/\s+/);
}

function definition() {
  return (
    definePipeline('news', { inputs: { sources: input<Article[]>() } })
      .task('englishNews', {
        name: 'Generate English article',
        dependencies: ['sources'],
        execute: ({ sources }, ctx) =>
          ctx.step('Read sources and compose article', async () => {
            calls++;
            await delay(fast ? 0 : 180);
            return {
              title: sources[0]?.title ?? '',
              content: sources.map((source) => source.content).join(' '),
            };
          }),
      })
      .task('englishTags', {
        name: 'Generate English tags',
        dependencies: (refs) => ({
          content: refs.englishNews.select((article) => article.content),
        }),
        execute: ({ content }, ctx) => ctx.step('Extract keywords', () => keywords(content)),
      })
      .task('polishNews', {
        name: 'Translate article to Polish',
        dependencies: ['englishNews'],
        execute: ({ englishNews }, ctx) =>
          ctx.step('Simulate Polish translation', () => translate(englishNews, 'pl')),
      })
      .task('germanNews', {
        name: 'Translate article to German',
        dependencies: ['englishNews'],
        execute: ({ englishNews }, ctx) =>
          ctx.step('Simulate German translation', () => translate(englishNews, 'de')),
      })
      .task('spanishNews', {
        name: 'Translate article to Spanish',
        dependencies: ['englishNews'],
        execute: ({ englishNews }, ctx) =>
          ctx.step('Simulate Spanish translation', () => translate(englishNews, 'es')),
      })
      .task('polishTags', {
        name: 'Generate Polish tags',
        dependencies: (refs) => ({ content: refs.polishNews.select((article) => article.content) }),
        execute: ({ content }, ctx) => ctx.step('Extract keywords', () => keywords(content)),
      })
      .task('germanTags', {
        name: 'Generate German tags',
        dependencies: (refs) => ({ content: refs.germanNews.select((article) => article.content) }),
        execute: ({ content }, ctx) => ctx.step('Extract keywords', () => keywords(content)),
      })
      .task('spanishTags', {
        name: 'Generate Spanish tags',
        dependencies: (refs) => ({
          content: refs.spanishNews.select((article) => article.content),
        }),
        execute: ({ content }, ctx) => ctx.step('Extract keywords', () => keywords(content)),
      })
      // Keep the public result separate from internal task keys and execution history.
      .output((r) => ({
        en: { article: r.englishNews, tags: r.englishTags },
        pl: { article: r.polishNews, tags: r.polishTags },
        de: { article: r.germanNews, tags: r.germanTags },
        es: { article: r.spanishNews, tags: r.spanishTags },
      }))
      .build()
  );
}

function makeEngine(storage = persistent ? jsonStorage(directory) : memoryStorage()) {
  return createContainer({ storage, pipelines: { news: definition() } });
}

function onStatus(run: RunRecord) {
  for (const task of run.tasks) {
    const signature = `${task.status}|${task.activity ?? ''}|${task.waitingFor.join(',')}`;

    if (previous.get(task.key) === signature) {
      continue;
    }

    previous.set(task.key, signature);

    if (!verbose && !['running', 'completed', 'failed'].includes(task.status)) {
      continue;
    }

    const activity = task.activity ? ` | ${task.activity}` : '';
    const waiting =
      task.status === 'waiting' && task.waitingFor.length
        ? ` | waiting for ${task.waitingFor.join(', ')}`
        : '';

    console.log(`  ${task.status.padEnd(10)} ${task.name}${activity}${waiting}`);
  }
}

async function scenario(name: string, expected: number, operation: () => Promise<unknown>) {
  previous = new Map();
  calls = 0;

  console.log(`\n=== ${name} ===`);
  await operation();
  assert.equal(calls, expected, name);
  console.log(`Simulated AI calls: ${calls} (expected ${expected})`);
}

async function main() {
  const engine = makeEngine();

  if (args.includes('--resume')) {
    const saved: unknown = JSON.parse(await readFile(manifest, 'utf8'));

    if (
      !saved ||
      typeof saved !== 'object' ||
      !('generationId' in saved) ||
      typeof saved.generationId !== 'string'
    ) {
      throw new Error('Invalid demo manifest');
    }

    const flow = await engine.pipelines.news.loadByExecution(saved.generationId);
    console.log(`Restored flow ${flow.id} using historical generation ${saved.generationId}`);

    await scenario('Refresh persisted results in a new process', 0, () =>
      flow.refresh({ onStatus }),
    );

    console.log(await flow.getOutput());
    return;
  }

  const flow = await engine.pipelines.news.create({
    sources: [
      { title: 'Research update', content: 'New research published' },
      { title: 'Follow-up', content: 'Independent confirmation' },
    ],
  });

  await scenario('Initial multilingual article', 8, () => flow.refresh({ onStatus }));

  const original = await flow.requireExecution('polishTags');
  const german = await flow.requireExecution('germanNews');
  const english = await flow.requireExecution('englishNews');
  const restored = await engine.pipelines.news.loadByExecution(original.id);

  console.log(`\nRestored ${restored.id} from historical tag ID ${original.id}`);
  await scenario('Refresh without changes', 0, () => restored.refresh({ onStatus }));

  translationRevision++;

  await scenario('Force Polish translation; update dependent tags', 2, () =>
    restored.regenerate('polishNews', { cascade: true, onStatus }),
  );

  assert.equal((await restored.requireExecution('germanNews')).id, german.id);
  assert.equal((await restored.requireExecution('englishNews')).id, english.id);

  await scenario('Identical Polish translation; skip unchanged tags', 1, () =>
    restored.regenerate('polishNews', { cascade: true, onStatus }),
  );

  await restored.setInputs({
    sources: [{ title: 'Updated research', content: 'New findings confirmed' }],
  });

  console.log('\nPlan after source update:');
  console.table(await restored.plan());

  await scenario('Update source; recompute affected graph', 8, () =>
    restored.refresh({ onStatus }),
  );

  const history = await restored.getHistory('polishTags');

  console.log(
    '\nPolish tag history:',
    history.map((execution) => ({
      id: execution.id,
      output: execution.output,
      upstream: execution.dependencies,
    })),
  );

  if (persistent) {
    await mkdir(directory, { recursive: true });
    await writeFile(manifest, JSON.stringify({ generationId: original.id }, null, 2));
    console.log(
      '\nSaved historical ID. Run npm run example:resume to restore it in another process.',
    );
  }

  console.log('\nAll playground assertions passed. No external AI calls were made.');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
