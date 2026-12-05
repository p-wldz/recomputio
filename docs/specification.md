# Product and architecture specification

## Canonical scenario

Inputs are a list of English-language sources. One task creates an English article. Independent tasks generate English tags and translations into Polish, German and Spanish. Each translated article has its own tag task. Tags may depend on the article content field alone. All eight outputs have stable task IDs and typed aliases. Source changes do not automatically imply every downstream output changes.

| Operation                                       | Expected simulated calls |
| ----------------------------------------------- | -----------------------: |
| First refresh                                   |                        8 |
| Refresh without changes or after restart        |                        0 |
| Force Polish translation with changed content   |                        2 |
| Force Polish translation with identical content |                        1 |
| Regenerate only Polish tags                     |                        1 |
| Update all source content, changed descendants  |                  Up to 8 |
| Change only title; tags use content             |             No tag calls |
| Add French branch                               |                        2 |
| Manually override Polish content (planned)      | 1 for tags after refresh |
| Restore previous matching execution (planned)   |        0 if all reusable |

Calls are simulated task invocations, not guaranteed savings in actual currency. A forced cascade option may explicitly request additional calls; the default cascade is incremental.

## Public API direction

The fluent API is now the primary contract. See the README for all implemented methods and `docs/api.md` for edge cases.

```ts
const news = definePipeline('news', {
  inputs: { sources: input<string[]>() },
  storage: jsonStorage('./data'),
})
  .task('article', {
    dependencies: ['sources'],
    execute: ({ sources }) => generateArticle(sources),
  })
  .task('polish', {
    dependencies: ['article'],
    execute: ({ article }) => translate(article, 'pl'),
  })
  .task('tags', {
    dependencies: (refs) => ({ content: refs.polish.select((article) => article.content) }),
    execute: ({ content }) => generateTags(content),
  })
  .output(({ article, polish, tags }) => ({ article, polish, keywords: tags }))
  .build();

const result = await news.run({ sources: sourceDocuments }, { key: 'news-123' });
const flow = await news.loadByKey('news-123');
const generation = await flow.requireExecution('tags');
const restored = await news.loadByExecution(generation.id);
await restored.regenerate('polish', { cascade: true });
const updated = await restored.getOutput();
```

`generateArticle`, `translate` and `generateTags` are application functions, not library functions. Their return types are inferred. An input with no type witness cannot be inferred from nothing. Use `input<T>()`, a real default, or future schema inference. No dummy values. A pipeline without required inputs may run without an argument. A reusable definition can be executed standalone or bound to one or more containers. Binding must not mutate its standalone runtime. A pure synchronous output mapper defines the final result while intermediate tasks remain available.

### Container and runtime admission

`createContainer({ pipelines, storage, autoStart: false })` supports external leader-election callbacks: `start()` on acquire, `stop({ strategy: 'cancel' })` on revoke. This is local admission control, not distributed ownership. Default lazy start makes simple applications convenient; explicit start prevents followers from accidentally executing before leadership. Lifecycle operations must not delete persistent data or close caller-owned resources. Graceful shutdown waits for admitted runs, cancellation propagates an AbortSignal and prevents later task commits. Timeouts, drain policies, distributed fencing and actual worker termination remain planned.

## Persistence and historical identity

The registered code definition is not serialized. Save task IDs, dependency edges or a definition snapshot, inputs, task versions, execution records, current pointers and run state. A historical execution ID always resolves to the owning flow even after its output is superseded. Reading that execution returns historical output; loading the flow returns its current state. Regenerating normally uses registered current code and current inputs; replay of historical code requires explicit archived implementations. Never evaluate stored JavaScript.

Future state model: immutable executions, current pointers, flow revision manifests, run records, stable node instances, indexed lookup, and an optional event outbox. Separate task implementation version, schema version and storage format version. Version changes must never reinterpret old output silently.

## Type contracts

- `task()` infers dependencies and awaited result from functions. No mandatory output interface or cast.
- `build()` preserves literal pipeline ID and exported aliases, including different output types.
- `get()` returns inferred type or undefined; `getResults()` is partial; `requireResults()` checks all exported results are fresh before returning a complete result map.
- `loadByExecution(string)` narrows through the registered pipeline union. A pipeline-specific load validates membership at runtime. A string from HTTP does not carry compile-time provenance.
- Optional schemas validate at boundaries. Without schemas, persisted values are trusted only within the documented version and serialization contract. Treat unknown inputs as unknown until validated.
- Events should form discriminated unions of task keys and output types. A task-scoped listener infers exactly that task's output.

## Regeneration semantics

Refresh compares each task fingerprint against its current saved execution. The fingerprint includes explicit implementation version and resolved dependency values. Upstream execution ID is lineage, not cache identity. A new execution that yields identical selected values should not invalidate a child. A forced root always runs; its children run only as required unless a separate force-descendants policy is selected. Reject missing or stale ancestors before a partial run starts. `plan()` is read-only and may report conditional downstream work. `get()` is a last-known read, not a guarantee of freshness.

Future API proposals (not implemented):

```ts
await flow.override('polish', correctedArticle);
await flow.refresh();
await flow.restoreResult('polish', oldExecutionId);
await flow.removeOverride('polish');
const plan = await flow.plan({ from: 'polish' });
```

An override must have explicit provenance and persistence. Define whether refresh respects or invalidates it when upstream changes; default to preserving it and reporting conflict. Restore must not erase history. A full snapshot needs the current-pointer map at a specific revision, including independent branches.

## Live execution and events

A flow is long-lived; a run is one attempt to update all or part of it. A run must expose actual task names, states, waiting dependencies, start/end timestamps, current activity, errors and execution IDs. The engine knows task state automatically; it cannot know internals of an arbitrary function. Use `await ctx.setActivity()` or `await ctx.step()` for explicit detail. Keep task activity and overall readiness separate from run progress. Count cache hits as settled for the run, not as newly executed AI calls.

Future API proposals:

```ts
const run = await flow.startRegeneration('polish', { cascade: true });
for await (const status of run.watch()) {
  // Send a snapshot to SSE or render a CLI status table.
  console.log(status);
}
await run.wait();
```

Listeners should be scoped, typed and removable. Default to a per-runtime local bus; do not force a global singleton. A distributed bus is optional and does not provide durable processing by itself. Emit after commit; use persisted events/outbox for reliable delivery. Multiple processes require atomic claims and fencing. `stop()` must not close caller-owned clients.

## Storage adapters

Memory for tests, JSON for local single-process workloads, SQLite for standalone persistence, MongoDB and Redis for existing infrastructure. Users must not manage internal migrations manually. Adapter packages initialize and version their own structures. Redis durability depends on server configuration, and MongoDB transactions depend on deployment topology. Support custom drivers through a documented capability-aware contract. Storage changes must not affect inferred public types.

## Automatic triggers

Keep opt-in. Changes can be detected through explicit inputs, external source fetching, file or value dependencies, events or scheduled polling. Source type is inferred from the fetch function. Coalesce bursts with debounce and enforce budgets. Never treat local timers as durable scheduling. Cross-flow dependencies require explicit instance binding and cycle checks. Keep the core usable without a scheduler, event bus server or AI provider.

## Non-goals

No hosted execution service, mandatory agent framework, DSL compiler, mandatory ORM, mandatory AI SDK, exactly-once guarantee for external calls, or automatic discovery of arbitrary closure dependencies. Keep the initial implementation small and verify its contracts before scaling.
