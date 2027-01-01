# Recomputio

**Define once. Persist everything. Recompute only what changed.**

Recomputio is a TypeScript engine for building reliable, cost-aware workflows from ordinary JavaScript functions. It remembers the work your pipeline has already completed, detects which inputs actually changed, and reruns only the affected tasks.

That means faster iteration, lower AI and infrastructure costs, and a clear execution history you can inspect or resume later. Use it for AI content generation, document enrichment, reports, translations, data processing, and other workflows where the output is built from multiple dependent steps.

```bash
npm install recomputio
```

## Contents

- [Quick start](#quick-start)
- [When to use Recomputio](#when-to-use-recomputio)
- [How a pipeline works](#how-a-pipeline-works)
- [Inputs and tasks](#inputs-and-tasks)
- [Final output](#final-output)
- [Incremental execution](#incremental-execution)
- [Persistence and history](#persistence-and-history)
- [Containers and lifecycle](#containers-and-lifecycle)
- [Live status and logging](#live-status-and-logging)
- [Task context](#task-context)
- [API reference](#api-reference)
- [Examples and simulation](#examples-and-simulation)
- [Development and release](#development-and-release)
- [Current scope](#current-scope)

## Quick start

Node.js 22.16+ and TypeScript are recommended. Install the package with `npm install recomputio`. To work from source, clone/download this repository and build it locally. `npm pack` creates a tarball that can be installed in another project.

```ts
import { definePipeline } from 'recomputio';

const hello = definePipeline('hello')
  .task('message', { execute: () => 'Hello, world!' })
  .output(({ message }) => message)
  .build();

console.log(await hello.run()); // Hello, world!
```

No container, storage configuration, SDK, or extra output interfaces are required. A standalone pipeline initializes its own in-memory runtime on first execution. The same definition can also be bound to a container without changing its code.

## When to use Recomputio

Use Recomputio when a result is derived through several named computations and repeating all of them would be wasteful. It is especially useful when one or more tasks call an expensive AI model, query a slow service, or produce results that must be inspected later.

- **AI content pipelines:** generate an article, translate it, extract tags, and create a summary. If an editor regenerates only the Polish translation, the original article and other translations stay reusable.
- **Document enrichment:** extract text, classify it, create embeddings, and produce metadata. Changing a document reruns only the affected branch, while unchanged documents keep their prior work.
- **Reports and derived data:** load source records, calculate metrics, render a report, and persist the execution history. A change to one input recalculates the dependent results instead of rebuilding every report.
- **Human-in-the-loop workflows:** keep a stable flow key for a draft, inspect the plan, then selectively regenerate the task that needs a new result.

It is a good fit when you can name dependencies explicitly. A single unrelated function call does not need a pipeline.

## How a pipeline works

A pipeline is a reusable graph. A flow is one durable instance of that graph, usually identified by a business key such as a document ID or draft ID.

```text
sources ──> article (AI) ──> Polish translation ──> Polish tags (AI)
                         └─> German translation ──> German tags (AI)
```

- `input()` declares a value supplied by the caller, such as source documents or a chosen language.
- `.task()` declares a named unit of work. Its result is fingerprinted, persisted, and reused while its declared dependency values are unchanged.
- `dependencies` describe exactly which earlier inputs or task results matter. A selector can depend on one field, so unrelated changes do not trigger downstream work.
- `.output()` maps fresh task results to the value returned by `run()`. It is a synchronous projection, not another persisted task.

A task is the unit to use for expensive or independently rerunnable work. Inside a task, `ctx.step()` only changes the activity text visible to status observers while it runs a callback. It does not create a separate cache entry, execution record, or recovery checkpoint.

## Inputs and tasks

```ts
import { definePipeline, input } from 'recomputio';

const article = definePipeline('article', {
  inputs: {
    sources: input<string[]>(),
    language: input('en'),
  },
})
  .task('article', {
    dependencies: ['sources', 'language'],
    execute: ({ sources, language }) => ({
      title: `Article (${language})`,
      content: sources.join(' '),
    }),
  })
  .task('tags', {
    dependencies: (refs) => ({
      content: refs.article.select((article) => article.content),
    }),
    execute: ({ content }) => content.split(' '),
  })
  .build();

const result = await article.run({ sources: ['New findings'] });
console.log(result.article.title, result.tags);
```

`input<T>()` declares a required input. `input(defaultValue)` declares an optional input with a real default and infers its type. No dummy arrays or placeholder strings are needed. Inputless pipelines support `run()` with no arguments. For keyed inputless pipelines use `run(undefined, { key: 'report-1' })`.

Task dependencies can be omitted for root tasks, expressed as a list of previously registered keys, or supplied as a callback returning aliased typed references. A selector tracks the projected value, not the whole parent result. Dependencies are declared explicitly; arbitrary closure variables are not tracked. Tasks support both synchronous and asynchronous `execute` functions, with `Awaited` return-type inference. A task key must be unique and cannot collide with an input key. Add a `version` when the behavior or semantics of a task changes.

Builder calls return a new definition, so a partial builder can be reused for different graphs. Only earlier nodes can be referenced, preventing forward dependencies and cycles. The runtime also rejects unknown keys and references from unrelated definitions.

## Final output

By default, `run()` returns an object containing every task result. Use `.output()` to map those results into the public result shape:

```ts
const pipeline = definePipeline('example', { inputs: { text: input<string>() } })
  .task('clean', {
    dependencies: ['text'],
    execute: ({ text }) => text.trim(),
  })
  .task('uppercase', {
    dependencies: ['clean'],
    execute: ({ clean }) => clean.toUpperCase(),
  })
  .output(({ uppercase }) => ({ message: uppercase, length: uppercase.length }))
  .build();

const result = await pipeline.run({ text: ' Hello world ' });
// Inferred: { message: string; length: number }
```

The mapper is synchronous and should be pure. Its return value is not persisted, so it may be any ordinary JavaScript value; task results themselves must remain JSON-compatible to be stored. It is not a task: it has no execution ID, retry, dependency fingerprint, or separate persisted result. It runs on every final output read; changing only the mapping does not regenerate the task results. Put costly or asynchronous work in a task instead. `flow.getOutput()` checks freshness before mapping. If the mapper throws, the call rejects, but previously successful task executions and the completed execution run remain saved.

Internal task results, execution history and selective regeneration remain accessible even when the output excludes those fields.

## Incremental execution

Without a business key, each call to `run` creates a fresh flow. Supply a stable business key to reuse a flow and update its inputs:

```ts
await article.run({ sources: ['A'] }, { key: 'news-123' });
await article.run({ sources: ['A'] }, { key: 'news-123' }); // Zero task calls.
await article.run({ sources: ['A', 'B'] }, { key: 'news-123' });

const flow = await article.loadByKey('news-123');
console.table(await flow.plan());
await flow.regenerate('tags'); // Force only this task.
```

The key is scoped to a pipeline ID within its storage. `run()` supplies a complete new set of inputs (omitted defaulted inputs reset to their defaults). `flow.setInputs()` supplies a partial update and does not automatically execute. Call `refresh()` to update outdated tasks. Fingerprints use canonical resolved dependency values and explicit task versions. A changed parent execution does not invalidate a child when its selected values are identical.

`regenerate(task, { cascade: true })` forces the root and visits descendants incrementally; it does not force every descendant. Partial regeneration rejects missing/stale ancestors. `get()` reads the last saved value, which may be stale. `getFresh()`, `requireResults()` and `getOutput()` check current dependencies. Freshness is conservative until upstream tasks have settled. `plan()` is a read-only plan with conditional downstream work, not a guaranteed call count. Each item also has `work`: `reuse`, `execute`, `conditional`, `blocked`, or `outside`, so callers can count definite work without parsing reason text. Pass `plan({ inputs: { sources: nextSources } })` to preview a partial input patch, `plan({ from: 'tags', cascade: true })` to preview the same scope as selective regeneration, or `plan({ only: ['tags'] })` to inspect selected outputs and whether their unselected dependencies block them; none saves or calls a task.

For the AI graph above, regenerating `Polish translation` reruns that translation and then checks `Polish tags`. It does not regenerate the article, German translation, or German tags. If the new translation has the same selected content as before, Recomputio reuses the existing tags instead of paying for another tag-generation call.

## Persistence and history

### Optional orchestration persistence

Applications that already own canonical job and task state can use the generic
orchestration boundary without handing that state to Recomputio. Exported
`OrchestrationAdapter` implementations provide atomic task claims, durable
status, heartbeats, progress, bounded retry, cancellation, stale-task recovery,
status queries, results, and durable events. `memoryOrchestrationAdapter()` is
useful for tests; `sqliteOrchestrationAdapter(client)` accepts an existing
SQLite client and creates only its namespaced adapter tables. The client remains
the source of truth; this persistence is an optional execution layer or cache,
not a replacement for the client database.

`SequentialRunner` claims one task at a time. A retryable failure is scheduled
again only before `maxAttempts` is exhausted and only after `retryAfter`; a
non-retryable or exhausted failure is permanent. Failure history and the last
error remain queryable. Heartbeats let a later process recover stale running
tasks, while queued cancellation is durable and running cancellation is
cooperative through `AbortSignal`. Results and completion events are idempotent.
Tasks may name completed task IDs in `dependsOn`; those prerequisites are
enforced by atomic claiming. The runner waits for a due retry, and
`runner.cancel()` stops its current cooperative execution loop.

The SQLite adapter receives an existing client through the small `SqliteClient`
contract (`exec`, `run`, `get`, `all`, and `transaction`). It initializes only
its own namespaced tables and never closes the client. This keeps the embedding
application's database canonical while Recomputio supplies optional execution
coordination and caching. The adapter works with Node.js 22.16+'s built-in
`node:sqlite`; other SQLite clients can be used through the same contract. See
the [SQLite orchestration recipe](examples/recipes/19-sqlite-orchestration.ts)
for a complete file-backed example.

```ts
import { definePipeline, input, jsonStorage } from 'recomputio';

const text = definePipeline('text', {
  storage: jsonStorage('./.recomputio/text'),
  inputs: { value: input<string>() },
})
  .task('tags', {
    dependencies: ['value'],
    execute: ({ value }) => value.split(' '),
  })
  .build();

const { flowId, runId, results, stats } = await text.runDetailed(
  { value: 'Hello world' },
  { key: 'document-1' },
);
const flow = await text.load(flowId);
const generation = await flow.requireExecution('tags');
const restored = await text.loadByExecution(generation.id);
console.log(await restored.getOutput());
console.log(await restored.getHistory('tags'));
```

`jsonStorage(directory)` automatically creates its directory. It is single-writer/single-process only; use one adapter instance per directory. `memoryStorage()` is isolated and volatile. The stored values must be plain JSON-compatible data, not dates, functions, maps, undefined, circular references, non-finite numbers or class instances. Serialize complex domain values explicitly. JSON storage loads the latest flow with all its history; it never serializes executable JavaScript. Re-register compatible pipeline definitions after restart. `loadByExecution(oldId)` resolves the owning flow even after regeneration; `getExecution(task, oldId)` reads the historical result itself. `runDetailed` returns the run ID, flow ID, mapped output and counts of executed/reused tasks.

## Containers and lifecycle

```ts
import { createContainer, jsonStorage } from 'recomputio';

const container = createContainer({
  storage: jsonStorage('./.recomputio/worker'),
  pipelines: { article, text },
  autoStart: false,
});

container.start();
await container.pipelines.article.run({ sources: ['A'] }, { key: 'news-123' });
await container.stop({ strategy: 'graceful' });
```

A container shares storage and local status subscriptions across its registered pipelines, with independent lifecycle from other containers and standalone bindings. It does not mutate pipeline definitions. Container storage takes precedence over standalone storage; absent explicit storage, each container owns a new in-memory adapter.

By default the runtime starts lazily on the first execution. With `autoStart: false`, work is rejected until `start()` is called, useful for external leader election. `pause()` rejects new execution requests while admitted runs finish; `resume()` admits work again. `stop()` rejects new execution and waits for admitted operations. `stop({ strategy: 'cancel' })` requests cancellation and waits for active work to settle; tasks receive `ctx.signal`. No new descendants run after cancellation. `start()` can restart a stopped runtime. `dispose()` cancels, waits and permanently disables execution, clearing local subscriptions. Storage is not deleted and external clients are not closed. Reads and flow creation remain possible while execution is stopped. A caller can still change saved inputs through a loaded flow; stopping is not an authorization boundary.

Stopping cannot forcibly terminate arbitrary JavaScript or undo a provider call. Pass `ctx.signal` into SDKs that support abort. A task that ignores cancellation can delay shutdown. No timeout/force strategy, process-level termination, distributed leader election or fencing is currently implemented. For leader election, integrate your existing service and use `autoStart: false`. See `examples/recipes/11-leader-election.ts` for a local simulation.

## Live status and logging

```ts
import { consoleLogger } from 'recomputio';

const unsubscribe = article.onStatus(consoleLogger());
try {
  await article.run({ sources: ['A'] });
} finally {
  unsubscribe();
}
```

Or attach a per-run status callback:

```ts
await article.run(
  { sources: ['A'] },
  {
    onStatus: (run) => {
      console.log(run.tasks.filter((task) => task.status === 'running'));
    },
  },
);
```

Use `container.onStatus(({ pipelineId, run }) => ...)` for all registered pipelines. Local observers receive detached snapshots after successful persistence commits. Observer failures do not fail task execution. Unsubscribe when finished. Asynchronous observers are not awaited or ordered; use a durable event adapter (planned) for reliable delivery. Logging is opt-in and does not print raw inputs or outputs by default.

A task can report what it is doing, not just a percentage:

```ts
const report = definePipeline('report')
  .task('data', {
    name: 'Prepare report',
    execute: async (_, ctx) => {
      await ctx.setActivity('Reading records');
      const records = await ctx.step('Calculate totals', () => [1, 2, 3]);
      return records.length;
    },
  })
  .build();
```

`getStatus(runId?)` returns persisted run/task states, including current activity, measurable progress, waiting dependencies, execution IDs, timestamps and errors. `container.getActiveRuns()` lists persisted running records for registered pipeline IDs (not a guarantee of live workers after crashes). Recomputio cannot infer the internals of opaque functions; use context activity and progress methods to explain them. Independent tasks are currently executed sequentially.

For an API that returns before execution finishes, use a run handle:

```ts
const run = await article.startRun({ sources: ['A'] }, { key: 'news-123' });
// The first run record is saved before these IDs become available.
console.log(run.flowId, run.runId);
for await (const status of run.watch()) {
  console.log(status.status, status.progress);
}
const result = await run.wait(); // The inferred final output.
```

Another handler can call `article.loadByRun(runId)` and then `flow.getStatus(runId)` or `flow.watch(runId, { signal })`. Subscribe at container, pipeline, flow (`flow.onStatus(callback, { runId? })`), or handle scope (`run.onStatus(callback)`). Callbacks observe future updates; streams start from saved status and end at completion, failure, cancellation, or watcher abort. Aborting a watcher does not cancel execution. Slow stream consumers receive coalesced snapshots rather than an unbounded event queue. Notifications stay within the same runtime; storage lookup works separately, but cross-process notifications and recovery remain planned.

Run `npm run example:api` for a loopback HTTP server with `POST /runs`, `GET /runs/:id`, and `GET /runs/:id/events` (SSE). See [the HTTP example guide](examples/README.md#http-api) for requests and limits.

## Task context

Every `execute(dependencies, ctx)` receives only its declared dependency values and a context for the current task attempt. Use it for correlation, cooperative cancellation, and an honest human-readable description of work in progress. It does not add graph nodes or alter what is cached.

```ts
.task('summary', {
  dependencies: ['document'],
  execute: async ({ document }, ctx) => {
    // Useful in provider logs: these IDs identify this exact task attempt.
    logger.info({ flowId: ctx.flowId, runId: ctx.runId, executionId: ctx.executionId });

    await ctx.setActivity('Removing duplicate paragraphs');
    const paragraphs = await ctx.step('Writing summary', () => summarize(document));

    return paragraphs;
  },
})
```

`ctx.flowId` identifies the durable flow, `ctx.runId` identifies this refresh/regeneration attempt, and `ctx.executionId` identifies this particular execution of the task. They are useful for logs and support tooling; do not parse their values or use them as business keys. `ctx.signal` is an `AbortSignal`: pass it to APIs that support cancellation, such as `fetch`, SDK calls, or `node:timers/promises`.

`await ctx.setActivity(message)` saves the current activity so status observers can show a useful explanation while the task is running. `await ctx.step(name, callback)` is exactly this convenience wrapper:

```ts
await ctx.setActivity(name);
return await callback();
```

It preserves the callback's return type and propagates its errors. Its only purpose is better live status. For example, a UI or console logger can change from `running: summarize` to `running: Calling OpenAI` while the provider request is pending.

Declare known work once with `progress: { total }` on a task, then call `await ctx.progress.increment(message?, amount?)` after completed units. `amount` defaults to one, so a completed batch can advance several units at once. A successful task always settles its own progress to its declared total, even if it never calls a progress helper. A task without a declared total counts as one unit in the run-level total. `await ctx.progress.setTotal(total, message?)` initializes a dynamic total, while `await ctx.reportProgress({ completed, total, message? })` remains available for batches or externally supplied counters. `run.progress` sums selected task totals and their completed work; a partial regeneration excludes `outside` tasks. Both counts must be safe integers, `total` must be positive, and `completed` must be between zero and `total`. Use progress only when the task knows a real unit of work, such as processed records or downloaded files; do not invent percentages for an opaque provider request. See [`14-task-progress`](examples/recipes/14-task-progress.ts) and [`15-run-progress`](examples/recipes/15-run-progress.ts) for runnable examples.

Use `step` for a single, named operation inside a longer task:

- calling an AI provider (`ctx.step('Calling OpenAI', () => client.responses.create(...))`);
- downloading an input file (`ctx.step('Downloading invoice PDF', () => fetch(...))`);
- running one slow query (`ctx.step('Loading customer orders', () => db.query(...))`).

Use `setActivity` when one phase contains several statements. Use neither when no one needs live status; calling the function directly is equivalent for the task result. If the work needs its own fingerprint, history, selective regeneration, or cache reuse, make it another pipeline task rather than a `step`.

Neither method creates a nested task, execution record, cache entry, retry boundary, timing span, or recovery checkpoint. See [`12-task-context`](examples/recipes/12-task-context.ts) for a complete runnable example that prints the activity observers receive.

## API reference

This table documents the implemented fluent API. Proposed APIs appear only in the roadmap. See [API contracts](docs/api.md) for edge cases, types and errors.

### Definition

| Method                         | Description                                                        |
| ------------------------------ | ------------------------------------------------------------------ |
| `definePipeline(id, options?)` | Start a typed definition. Options: `inputs`, standalone `storage`. |
| `input<T>()`                   | Required input with no default.                                    |
| `input(defaultValue)`          | Optional input with inferred type and default.                     |
| `.task(key, config)`           | Append a task; `dependencies`, `execute`, `name?`, `version?`.     |
| `.output(mapper)`              | Define a synchronous final result projection.                      |
| `.build()`                     | Finalize a runnable definition.                                    |

### Runnable pipeline / container-bound pipeline

| Method                                   | Description                                                                               |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `run(inputs?, options?)`                 | Execute and return inferred final output.                                                 |
| `runDetailed(inputs?, options?)`         | Return `{ results, flowId, runId, stats }`.                                               |
| `startRun(inputs?, options?)`            | Return a persisted-startup handle with IDs, `wait`, `getStatus`, `onStatus`, and `watch`. |
| `create(inputs?, options?)`              | Create flow without executing; rejects an existing business key.                          |
| `load(flowId)`                           | Load current flow by ID.                                                                  |
| `loadByKey(key)`                         | Load business-keyed flow.                                                                 |
| `loadByExecution(executionId)`           | Load owning flow of any saved task execution.                                             |
| `loadByRun(runId)`                       | Load owning flow of a run.                                                                |
| `onStatus(callback)`                     | Subscribe locally; returns unsubscribe.                                                   |
| `start()`, `stop(options?)`, `dispose()` | Standalone lifecycle only; use container lifecycle for bound pipelines.                   |

`inputs` is required in TypeScript if any input is required. `run` options: `key?: string`, `onStatus?: (run: RunRecord) => void`. `create` accepts the same options shape but does not emit task status.

### Flow

| Method                                      | Description                                                          |
| ------------------------------------------- | -------------------------------------------------------------------- |
| `id`, `pipelineId`                          | Stable persisted identifiers.                                        |
| `setInputs(partialInputs)`                  | Persist partial input updates without executing.                     |
| `plan({ inputs?, from?, cascade?, only? })` | Read-only freshness or selected-output plan.                         |
| `refresh(options?)`                         | Execute outdated/missing tasks; returns run record.                  |
| `regenerate(task, options?)`                | Force one task; optional incremental cascade.                        |
| `get(task)`                                 | Last saved typed result or `undefined`.                              |
| `getFresh(task)`                            | Checked current result or `undefined`.                               |
| `getResults()`                              | Partial last-known result map.                                       |
| `requireResults()`                          | Complete fresh task map or error.                                    |
| `getOutput()`                               | Complete fresh mapped result or error.                               |
| `getHistory(task)`                          | Typed immutable execution history snapshots.                         |
| `requireExecution(task)`                    | Current saved execution or error (may be stale).                     |
| `getExecution(task, executionId)`           | Historical execution or `undefined`.                                 |
| `getStatus(runId?)`                         | Latest or specified persisted run record.                            |
| `onStatus(callback, { runId? }?)`           | Observe future local flow/run snapshots; returns unsubscribe.        |
| `watch(runId, { signal? }?)`                | Stream saved status and local updates until terminal state or abort. |

`refresh` options: `onStatus`. `regenerate` options: `cascade`, `onStatus`.

### Container and context

| Method / property                                      | Description                                                                |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| `createContainer({ pipelines, storage?, autoStart? })` | Bind independent managed runtime.                                          |
| `container.pipelines.<key>`                            | Inferred typed pipeline binding.                                           |
| `container.loadFlow(id)`                               | Resolve registered flow; narrow by `pipelineId`.                           |
| `container.loadByExecution(id)`, `.loadByRun(id)`      | Resolve owning registered flow.                                            |
| `container.status`                                     | `idle`, `running`, `paused`, `stopping`, `stopped`, `disposed`.            |
| `container.start()`, `.pause()`, `.resume()`           | Admission lifecycle.                                                       |
| `container.stop(options?)`, `.dispose()`               | Graceful/cooperative cancellation and shutdown.                            |
| `container.onStatus(callback)`                         | Observe all local pipelines.                                               |
| `container.getActiveRuns()`                            | Persisted running records for registered pipelines.                        |
| `ctx.flowId`, `ctx.runId`, `ctx.executionId`           | Execution context identifiers.                                             |
| `ctx.signal`                                           | Cooperative cancellation signal.                                           |
| `ctx.setActivity(message)`                             | Persist current human-readable activity. Await it.                         |
| `ctx.step(name, fn)`                                   | Set activity and execute a typed sync/async callback.                      |
| `memoryStorage()`, `jsonStorage(directory)`            | Built-in adapters.                                                         |
| `memoryOrchestrationAdapter()`                         | Generic volatile orchestration adapter for tests and embedding.            |
| `sqliteOrchestrationAdapter(client)`                   | Optional SQLite-backed orchestration adapter using an injected client.     |
| `SequentialRunner`                                     | Single-worker runner with retries, recovery, heartbeats, and cancellation. |
| `consoleLogger(write?)`                                | Status observer that prints transitions only.                              |

The previous prototype's `createPipeline`/`createEngine` reference API remains exported for compatibility with old fixtures. New examples and features use `definePipeline` and optional `createContainer`. See the roadmap for a migration/deprecation policy before the first stable release.

The table is an index, not a substitute for behavior. [`docs/api.md`](docs/api.md) now groups every implemented operation by intent, shows the smallest useful call, its result, and important failure/freshness rules. Start there when integrating an existing application.

## Examples and simulation

```bash
npm install
npm run example -- list
npm run example -- hello-world
npm run example -- incremental
npm run example -- live-status
npm run example -- all
```

All examples are commented in English and runnable without API keys or paid services. Each recipe teaches one feature. See [examples/README.md](examples/README.md) for a tour.

Full multilingual news simulation (8 tasks, real incremental behavior, fake providers):

```bash
npm run example:news
npm run example:verbose
npm run example:persist -- --fast
npm run example:resume -- --fast
```

The last two commands run in different processes. The first saves a historical tag execution ID to `.recomputio/playground-v2`; the second reloads it and verifies zero new simulated AI calls. The simulation also asserts 8 initial calls, 0 unchanged, 2 after a changed Polish translation, 1 for an identical forced translation, and 8 after source content changes. `--fast` removes artificial delays. `--verbose` prints waiting, running, cached and activity transitions.

## Development and release

```bash
npm install
npm run format
npm run check
npm run test:types
npm run test:all
npm pack --dry-run
```

The repository includes strict TypeScript, ESLint, Prettier, Changesets release PRs, Windows/Linux CI, and manually dispatched npm publishing through a protected environment. Run `npm run changeset` for public changes; the version PR generates [CHANGELOG.md](CHANGELOG.md). `npm run test:package` verifies the installed tarball and its inferred declarations. See the [release guide](docs/releasing.md) for owner setup, first publication, and the release process, and [verification](docs/verification.md) for actual results.

Codex reads [AGENTS.md](AGENTS.md). Claude Code shares the same instructions through [CLAUDE.md](CLAUDE.md). The detailed [roadmap](ROADMAP.md), [specification](docs/specification.md), [architecture](docs/architecture.md) and [agent workflow](docs/agent-workflow.md) are the implementation contract for future work.

## Current scope

Recomputio is designed for local workflows that benefit from typed definitions, persisted execution history, and incremental recomputation. The fluent engine and the optional orchestration runner are sequential; convenience runs in one binding are serialized. JSON storage is single-process. The injected SQLite orchestration adapter supports durable task claims, retries, recovery, cancellation, progress, results, and events without replacing an embedding application's canonical database. Runtime validation checks presence and JSON compatibility, while persisted outputs follow the documented version contract. Apply appropriate access controls and retention policies to stored inputs, outputs, and events. Parallel workers, distributed scheduling, schema validation, and cross-flow dependencies remain planned capabilities tracked in [ROADMAP.md](ROADMAP.md).

MIT license.
