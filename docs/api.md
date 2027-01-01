# Public API contracts

The README is the main API index. This page clarifies behavior that matters for integrators.

## Start here: choose the right operation

The examples below use an already-built `pipeline` and, where needed, a loaded `flow`. They show the real return value shape or observable effect; IDs are generated and therefore represented as placeholders.

| Goal                            | Smallest useful call                                         | Result / effect                                                                                              |
| ------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Run a one-off calculation       | `await pipeline.run({ text: ' hello ' })`                    | The inferred final output, for example `{ message: 'HELLO', length: 5 }`.                                    |
| Reuse a durable flow            | `await pipeline.run(input, { key: 'document-42' })`          | Replaces declared inputs, then runs only tasks whose fingerprints changed.                                   |
| Need IDs and task counts        | `await pipeline.runDetailed(input)`                          | `{ results, flowId: 'flow_…', runId: 'run_…', stats }`. `stats` counts tasks, not provider requests or cost. |
| Save inputs but run nothing     | `await pipeline.create(input, { key: 'document-42' })`       | A `flow`; no task is executed. An existing key is rejected.                                                  |
| Change some saved inputs        | `await flow.setInputs({ language: 'pl' })`                   | Persists the patch only. Follow with `refresh()` when ready to execute.                                      |
| Inspect prospective work        | `await flow.plan({ inputs: { text: 'draft' } })`             | A read-only task plan for saved or hypothetical inputs; no task or provider call occurs.                     |
| Update stale/missing work       | `await flow.refresh()`                                       | A persisted run record; matching tasks are marked `cached`.                                                  |
| Intentionally redo one task     | `await flow.regenerate('summary', { cascade: true })`        | Forces `summary`, then incrementally evaluates its descendants.                                              |
| Read a possibly old value       | `await flow.get('summary')`                                  | Last saved typed result or `undefined`; it can be stale.                                                     |
| Require a current public output | `await flow.getOutput()`                                     | Inferred `.output()` result, or rejection when any task is stale/missing.                                    |
| Explain current work to a user  | `await ctx.step('Calling summarizer', () => callProvider())` | Persists the activity, runs the callback, and returns its value. No nested task is created.                  |

### Minimal end-to-end result

```ts
const result = await pipeline.run({ text: ' hello ' });
// result is inferred as { message: string; length: number }
// result: { message: 'HELLO', length: 5 }
```

The same task results remain available through a loaded flow even when `.output()` returns only a subset or a transformed shape.

## Complete reference by object

This is the reference for the currently implemented public API. Each row answers the practical question: _when should I call this, and what changes or comes back?_ Methods listed in the roadmap but absent here are not implemented.

### Define a pipeline

| API                            | Use it when                                                                                                                           | Returns / changes                                                                     | Important rule                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `definePipeline(id, options?)` | Starting a reusable graph. `options.inputs` declares caller values; `options.storage` is only for this pipeline's standalone binding. | An immutable builder; no storage is created and no task runs.                         | `id` is the persisted pipeline identity. Keep it stable for existing data.                            |
| `input<T>()`                   | A caller must provide a value, such as `documentId` or `text`.                                                                        | A required typed input descriptor.                                                    | It is a TypeScript declaration, not runtime validation of JSON.                                       |
| `input(defaultValue)`          | An input may be omitted and has a real fallback.                                                                                      | An optional descriptor whose type comes from `defaultValue`.                          | Omitted values reset to this default on a keyed `run`; use `setInputs` to patch a saved flow.         |
| `.task(key, config)`           | A computation needs its own persisted result, fingerprint, history, and selective regeneration boundary.                              | A new builder with this task available to later tasks. No task runs yet.              | `key` is durable identity; add/change `version` when behavior changes. `name` is only a status label. |
| `.output(mapper)`              | Consumers should receive a smaller or reshaped final value than the complete task map.                                                | A terminal builder exposing only `.build()`. `mapper` runs when final output is read. | It is synchronous, not persisted, and must be pure because it can run more than once.                 |
| `.build()`                     | The graph is complete and ready to run.                                                                                               | A `RunnablePipeline`. No work starts.                                                 | Without `.output()`, `run()` returns the inferred map of every task result.                           |

`task` dependencies are the values that affect cache reuse. Use `dependencies: ['text']` for whole values. Use `dependencies: (refs) => ({ content: refs.article.select((article) => article.content) })` when only one field should invalidate the task. A root task omits `dependencies` entirely.

### Run or load a pipeline

| API                                       | Use it when                                                                 | Returns / changes                                                                                             | Important rule                                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `pipeline.run(inputs?, options?)`         | You want the final inferred output and do not need IDs or task counts.      | The `.output()` result, or the complete task result map. Creates a new flow unless `options.key` is supplied. | A keyed run replaces all declared input values, then refreshes incrementally.                      |
| `pipeline.runDetailed(inputs?, options?)` | You need links for later reads, auditing, or cache metrics.                 | `{ results, flowId, runId, stats: { executed, reused } }`.                                                    | Counts are task states, not provider calls, tokens, or cost.                                       |
| `pipeline.create(inputs?, options?)`      | You want to save a draft/flow before executing it.                          | A `flow`; no task, provider, or mapper runs.                                                                  | A supplied business key must not already exist for this pipeline.                                  |
| `pipeline.load(flowId)`                   | You already stored a flow ID.                                               | The current typed `flow`.                                                                                     | Rejects a missing ID or a flow belonging to another pipeline.                                      |
| `pipeline.loadByKey(key)`                 | Your application identifies flows by a durable document/draft key.          | The matching typed `flow`.                                                                                    | The key is scoped to this pipeline and storage; missing keys reject.                               |
| `pipeline.loadByExecution(executionId)`   | You kept a link to a historical task result.                                | The execution's current owning `flow`.                                                                        | It does not restore that historical revision; use `flow.getExecution` to inspect it.               |
| `pipeline.loadByRun(runId)`               | You kept a link to one refresh/regeneration attempt.                        | The current owning `flow`.                                                                                    | Use `flow.getStatus(runId)` to read the actual saved run record.                                   |
| `pipeline.onStatus(observer)`             | One UI/log subscriber only cares about this pipeline in this local runtime. | An `unsubscribe` function.                                                                                    | Snapshots arrive after persistence; delivery is local and best-effort, not a durable event stream. |
| `pipeline.start()`                        | A standalone pipeline was stopped and may admit work again.                 | Starts admission; no run starts by itself.                                                                    | Only affects this pipeline's standalone runtime.                                                   |
| `pipeline.stop({ strategy? })`            | You need standalone execution to stop taking new work.                      | Resolves after admitted work settles.                                                                         | `graceful` waits; `cancel` signals cooperative cancellation but cannot kill arbitrary JavaScript.  |
| `pipeline.dispose()`                      | The standalone binding is permanently no longer needed.                     | Cancels admitted work, removes local observers, and permanently disables execution.                           | Stored flows remain readable; storage is not deleted.                                              |

`options.key` is a business key such as `document-42`. `options.onStatus` is a temporary observer for this one run. Inputs are optional only when the definition has no required inputs.

### Work with a loaded flow

| API                                              | Use it when                                                                    | Returns / changes                                                       | Important rule                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flow.id`                                        | You need the durable storage ID for a link or later load.                      | The stable flow ID.                                                     | It is generated; do not use it as your business key.                                                                                                                                                                                                                                                                                                                                                |
| `flow.pipelineId`                                | A generic UI or registry needs to identify the definition.                     | The definition's stable pipeline ID.                                    | It is not the ID of this individual flow.                                                                                                                                                                                                                                                                                                                                                           |
| `flow.setInputs(patch)`                          | You want to edit saved inputs without causing work immediately.                | Persists only the supplied fields.                                      | Rejects while the flow is running; call `refresh()` later.                                                                                                                                                                                                                                                                                                                                          |
| `flow.plan({ inputs?, from?, cascade?, only? })` | You need to explain a refresh, selective regeneration, or selected outputs.    | Per-task `{ taskKey, name, status, work, reason, waitingFor }` entries. | Read-only: hypothetical inputs are never saved or executed. `work` is `reuse`, `execute`, `conditional`, `blocked`, or `outside`, so callers can estimate definite work without parsing reason text. `only` keeps selected outputs and marks all other tasks `outside`; missing or stale unselected dependencies make selected tasks `blocked`. `only` cannot be combined with `from` or `cascade`. |
| `flow.refresh({ onStatus? })`                    | You want all missing/stale work brought current.                               | A completed, failed, or cancelled `RunRecord`.                          | Reuses matching fingerprints as `cached`; it does not force unchanged tasks.                                                                                                                                                                                                                                                                                                                        |
| `flow.regenerate(task, { cascade?, onStatus? })` | A user explicitly wants one task recalculated.                                 | A `RunRecord`.                                                          | Forces only that task by default. With `cascade: true`, descendants are checked incrementally, not blindly forced.                                                                                                                                                                                                                                                                                  |
| `flow.get(task)`                                 | Showing the last completed value is acceptable while an update may be pending. | Last saved typed result or `undefined`.                                 | It may be stale.                                                                                                                                                                                                                                                                                                                                                                                    |
| `flow.getFresh(task)`                            | A single value must match current inputs/dependencies.                         | Current typed result or `undefined`.                                    | Returns `undefined` for missing _or_ stale; use `plan()` to distinguish them.                                                                                                                                                                                                                                                                                                                       |
| `flow.getResults()`                              | A UI needs all currently saved values, including old ones.                     | A partial task-result map.                                              | It can contain stale results and omit never-run tasks.                                                                                                                                                                                                                                                                                                                                              |
| `flow.requireResults()`                          | An internal consumer requires the complete, current task map.                  | Complete inferred task-result map.                                      | Rejects if any exported task is missing or stale.                                                                                                                                                                                                                                                                                                                                                   |
| `flow.getOutput()`                               | A consumer needs the public result selected by `.output()`.                    | The inferred final output.                                              | Rejects if any task result is missing/stale before the mapper runs.                                                                                                                                                                                                                                                                                                                                 |
| `flow.getHistory(task)`                          | You need every immutable saved execution of one task.                          | Typed execution records in stored order.                                | This is history; it does not change current state.                                                                                                                                                                                                                                                                                                                                                  |
| `flow.requireExecution(task)`                    | You need the current execution metadata and last saved output.                 | The current typed execution record.                                     | It may be stale; it only rejects when no result was ever saved.                                                                                                                                                                                                                                                                                                                                     |
| `flow.getExecution(task, executionId)`           | You have a historical execution ID and need that exact record.                 | The matching typed execution or `undefined`.                            | Does not require that execution to be current.                                                                                                                                                                                                                                                                                                                                                      |
| `flow.getStatus(runId?)`                         | A UI/log wants the latest run or a particular historical run.                  | A saved `RunRecord` or `undefined`.                                     | No argument means the most recently saved run, not necessarily a live worker.                                                                                                                                                                                                                                                                                                                       |

### Use a container

| API                                                         | Use it when                                                               | Returns / changes                                                            | Important rule                                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `createContainer({ pipelines, storage?, autoStart? })`      | Several definitions should share storage, lifecycle, and local observers. | An isolated container binding.                                               | It does not mutate pipeline definitions; the same definition can also run standalone. |
| `container.pipelines.name`                                  | Running/loading a pipeline through the shared container.                  | A bound pipeline with the same methods as `pipeline.run`, `load`, and so on. | Container storage/lifecycle applies to this binding.                                  |
| `container.onStatus(observer)`                              | One observer needs statuses across all registered pipelines.              | An `unsubscribe` function; callback receives `{ pipelineId, run }`.          | Local, post-commit, best-effort only.                                                 |
| `container.loadFlow(flowId)`                                | You know a flow ID but not which registered pipeline owns it.             | The correctly typed registered flow.                                         | Rejects if the owner is not registered in this container.                             |
| `container.loadByExecution(id)` / `container.loadByRun(id)` | Resolving a generic historic ID across registered pipelines.              | The correctly typed owning flow.                                             | These are lookups, not historical restoration.                                        |
| `container.status`                                          | Displaying or checking execution admission state.                         | `idle`, `running`, `paused`, `stopping`, `stopped`, or `disposed`.           | A persisted run marked `running` is not proof that another process is alive.          |
| `container.start()` / `container.resume()`                  | Admitting work, including a follower after external election.             | Sets the container to `running`.                                             | Does not automatically refresh flows.                                                 |
| `container.pause()`                                         | Temporarily rejecting new work while allowing admitted work to finish.    | Sets the container to `paused`.                                              | It is not cancellation and is not authorization.                                      |
| `container.stop({ strategy? })`                             | Stopping admission and waiting for active work.                           | Resolves when active operations settle, then state becomes `stopped`.        | `cancel` requests `AbortSignal` cancellation; non-cooperative tasks can delay it.     |
| `container.dispose()`                                       | Permanently retiring this runtime binding.                                | Cancels, waits, clears subscriptions, then state becomes `disposed`.         | It does not delete stored history or close caller-owned clients.                      |
| `container.getActiveRuns()`                                 | A local operations view needs persisted records still marked `running`.   | Matching `RunRecord[]` for registered pipelines.                             | It cannot prove those runs have a live worker after a crash.                          |

### Supporting helpers

| API                      | Use it when                                                           | Returns / changes                                                                            | Important rule                                                                                   |
| ------------------------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `ref.select(selector)`   | A downstream task depends on one field of an earlier result.          | A typed projected reference for a dependency callback.                                       | Only changes that selected value can invalidate the downstream task.                             |
| `memoryStorage()`        | Tests, demos, or deliberately temporary local execution.              | An isolated in-memory `StorageAdapter`.                                                      | All data is lost when the adapter/process is discarded.                                          |
| `jsonStorage(directory)` | Local persistence across process restarts.                            | A single-process JSON `StorageAdapter`.                                                      | One adapter instance per directory; no multi-process writer safety.                              |
| `consoleLogger(write?)`  | You need a quick human-readable local status log.                     | A status observer callback.                                                                  | It prints transitions/activity, not raw inputs or outputs; it is not structured/durable logging. |
| `StorageAdapter`         | Implementing custom storage.                                          | The `load`, revision-checked `save`, and `list` contract.                                    | Adapters must return detached records; database adapter compliance work is still planned.        |
| `OrchestrationAdapter`   | Embedding bounded task execution in an existing stateful application. | Atomic claims, status, heartbeat, retry, cancellation, recovery, results and durable events. | It is generic and optional; the embedding application's database remains canonical.              |
| `SequentialRunner`       | Running claimed orchestration tasks locally.                          | One task at a time with cooperative cancellation and bounded retries.                        | It does not provide parallel workers, distributed locking, or exactly-once provider calls.       |

The legacy `createPipeline`, `createEngine`, and `Flow` exports remain for compatibility with old fixtures. They are intentionally not the onboarding API; new integrations should use the fluent API and optional container above.

## Inference and graph construction

`definePipeline()` preserves literal pipeline IDs. `input<T>()` is a type witness, not a runtime validator. Defaults are cloned at use time. The fluent task method accumulates previous node keys and awaited output types; selectors infer the projected result. Unknown/duplicate keys and invalid dependencies should be rejected at compile time for literal definitions, with runtime checks for JavaScript consumers. Dynamic keys cannot give precise autocomplete without a static union.

A task's `name` is only display metadata. Its key is persisted identity; its `version` is part of the fingerprint. Renaming or changing semantics without a version is unsafe for existing data. There is no function-source hashing. Do not capture external mutable data without representing it in dependencies or forcing regeneration.

`.output()` is terminal in the builder and receives a complete fresh task result map. The return type is inferred across standalone and bound pipelines, typed flow loading and container registry unions. It must be synchronous; because its return value is not persisted, it is not limited to JSON-compatible values. Side effects in mappers are unsupported; the mapper may execute multiple times. Historical snapshots of a final mapper are not stored. Changing the mapper reconstructs a result from current intermediate data. Task outputs, in contrast, are persisted and must be JSON-compatible.

## Run and flow contracts

- `run` creates a new flow unless a `key` is supplied. A keyed call looks up the owning pipeline's business key, replaces all declared input values (including resolved defaults), then refreshes.
- `runDetailed` also returns the stable IDs and executed/reused counts. These are task counts, not AI requests or monetary cost.
- `create` does not execute. Explicit flow reads and mutations can occur while a container is paused or stopped. The execution lifecycle is not a security boundary.
- `refresh` walks registered tasks and reuses matching dependency fingerprints. `regenerate` forces exactly one target and optionally incrementally visits descendants. It refuses missing/stale required ancestors.
- `get`, `getResults`, and `requireExecution` read last-known state. `getFresh` returns undefined for a conservative stale/missing determination. `requireResults` and `getOutput` reject if any registered result is not fresh.
- `getHistory` and `getExecution` return detached persisted data. Loading an old execution ID does not restore its old flow revision. It returns the current owning flow.
- A failed or cancelled run may have saved earlier successful task outputs. No rollback is implicit. A failed mapper does not invalidate successfully completed tasks.

### Result reads: last-known versus fresh

```ts
const lastSaved = await flow.get('summary');
// A result from an earlier input revision is allowed here.

const current = await flow.getFresh('summary');
// `undefined` when the summary is missing or conservatively considered stale.

const output = await flow.getOutput();
// Rejects instead of returning a partial or stale public result.
```

Use `get` for a UI that deliberately shows the last completed value while an update is pending. Use `getFresh`, `requireResults`, or `getOutput` when stale data would be incorrect. `getResults` is the corresponding partial last-known map; `requireResults` is the complete fresh task map.

### History and IDs

```ts
const details = await pipeline.runDetailed({ text: 'hello' }, { key: 'document-42' });
// { flowId: 'flow_…', runId: 'run_…', results: ..., stats: { executed: 1, reused: 0 } }

const execution = await flow.requireExecution('summary');
const oldFlow = await pipeline.loadByExecution(execution.id);
```

`flowId` names the durable instance. `runId` names a single refresh/regeneration attempt. `executionId` names an immutable result from one task attempt. Loading by an old execution ID finds its current owning flow; it does not roll that flow back to historical state. Call `getExecution(task, executionId)` to inspect the historical record itself.

## Task execution and context

Task functions receive two arguments: typed values from exactly the dependencies they declared, then a `Context` for that task attempt.

```ts
.task('summary', {
  dependencies: ['document'],
  execute: async ({ document }, ctx) => {
    await ctx.setActivity('Cleaning document');

    return ctx.step('Generating summary', async () => {
      const response = await provider.summarize(document, { signal: ctx.signal });
      return response.text;
    });
  },
})
```

| Context member                          | What it contains                                                                       | Use it for                                                         | Do not treat it as                                                                   |
| --------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| `flowId`                                | Durable flow ID.                                                                       | Correlating application logs with one document/draft.              | A business key or authorization credential.                                          |
| `runId`                                 | ID of the current refresh or regeneration attempt.                                     | Grouping all task logs from one update.                            | A stable ID across later refreshes.                                                  |
| `executionId`                           | ID allocated to this task attempt before `execute` starts.                             | Provider tracing and a link to the saved execution after success.  | A guarantee that an output will be committed; cancellation/failure can prevent that. |
| `signal`                                | `AbortSignal` controlled by the admitted run.                                          | Passing to abort-aware SDKs, `fetch`, or timers.                   | Forced cancellation of arbitrary JavaScript or a rollback of external effects.       |
| `setActivity(message)`                  | Promise that resolves after the activity update is persisted and locally published.    | Announcing a phase such as `Reading source records`.               | Progress percentage, a nested task, or durable event delivery.                       |
| `task({ progress: { total } })`         | Declares a fixed measurable total for one task.                                        | Making task and run progress available before work starts.         | A synthetic count for opaque work; omitted tasks weigh one unit in a run.            |
| `progress.setTotal(total, message?)`    | Initializes a dynamic measurable total at zero, then persists and publishes it.        | Totals learned only while a task runs.                             | Changing a total after progress has started or a synthetic count for opaque work.    |
| `progress.increment(message?, amount?)` | Advances a declared total by one or more units, then persists and publishes it.        | Reporting completed units or batches without rebuilding a payload. | Use before `setTotal`, or a nested task or durable event delivery.                   |
| `reportProgress(progress)`              | Promise that resolves after measurable progress is persisted and locally published.    | Reporting batches or counters owned by another system.             | A synthetic percentage for opaque work, a nested task, or durable event delivery.    |
| `step(name, callback)`                  | Sets activity to `name`, invokes the callback, and resolves to its typed return value. | Labeling one opaque nested operation such as an SDK request.       | A checkpoint, retry boundary, cache entry, execution record, or timing span.         |

### When `step` is useful

`step` is intentionally small. It is useful only when somebody consumes live status and needs a more specific label than the task name. These two forms have the same observable context behavior:

```ts
const value = await ctx.step('Call provider', () => provider.call());

await ctx.setActivity('Call provider');
const sameValue = await provider.call();
```

For example, use `step` around a pending provider call, slow database query, or file download so a status UI can display `Calling provider`, `Loading orders`, or `Downloading file`. It does not make those operations safer, faster, retryable, or independently observable after the task completes.

Choose `step` when the label and one callback belong together. Choose `setActivity` for a phase that spans several statements. For normal measurable work, declare `task({ progress: { total } })` and call `progress.increment()` per completed unit, or pass an `amount` for a completed batch; successful task completion settles any declared total even when no helper was called. A task without a declaration weighs one in `run.progress`. Use `progress.setTotal(total)` only for totals learned while running, and `reportProgress({ completed, total, message? })` for batched or externally owned counters. Both counts are safe integers, `total` is positive, and `completed` is between zero and `total`. Progress does not change activity. If nobody reads live status, use neither: call the function directly. Both propagate callback/provider errors normally. If a unit needs its own fingerprint, history, selective regeneration, or cache reuse, make it another pipeline task rather than a `step`.

For a runnable version with deterministic output, see [`examples/recipes/12-task-context.ts`](../examples/recipes/12-task-context.ts).

## Lifecycle and concurrency

Standalone and container-bound execution use the same internal engine with separate runtime admission. The first runtime execution auto-starts unless the container opts out. `pause` rejects new admission, not active work. Graceful stop waits for admitted runs; cancel sends the signal to all admitted operations and waits for completion. Cancellation checks occur between tasks and before committing a task result. Cancellation cannot undo external side effects. If a task never settles, shutdown can wait indefinitely.

Definitions are reusable and bindings have separate state. Container storage overrides standalone storage. Supplying the same external storage object intentionally shares data, not lifecycle. Do not run the same logical flow concurrently across containers without appropriate claims and fencing; these are planned. The current per-binding serialization covers convenience create/run calls, not cross-binding or direct flow calls. Optimistic revision checks detect conflicting writes, but are not a distributed lock.

## Local observability

`await pipeline.startRun(inputs, options?)` returns a `RunHandle<Output>` after the initial run record is persisted. It uses the same admission, business-key behavior, and per-binding serialization as `runDetailed`; if a previous run occupies the binding, startup waits for it. It is not a durable queue. Validation, admission, or initial persistence errors reject startup. Subsequent execution errors reject `handle.wait()`, which returns the inferred mapped output on success. A mapper error rejects `wait()` while task execution status remains `completed`. Background rejections are handled internally even if the caller only polls status; applications can attach their own error reporting to `wait()`.

The handle exposes `flowId`, `runId`, `getStatus()`, `onStatus(callback)`, and `watch({ signal? })`. Reads and subscriptions stay pinned to that run even after a later refresh. `flow.onStatus(callback, { runId? })` subscribes to one flow, optionally one run; it returns unsubscribe. Independently loaded flows in the same fluent binding share notifications. A separate binding/runtime does not receive these notifications, even when it shares storage. Direct legacy `Flow` instances without a runtime reject subscriptions.

`flow.watch(runId, { signal? })` and handle streams subscribe before reading saved status, reconcile flow revisions, and then yield newer committed snapshots. Updates during the initial read may replace the initial snapshot with a newer one. Each iterator retains only the latest pending snapshot, so slow readers can skip intermediate activity/progress states. Terminal status is yielded before the iterator finishes; watching a completed historical run yields one snapshot. Unknown runs reject. An already-aborted signal produces no snapshots. Aborting a watcher ends it normally without cancelling the run; iterator return/break removes its subscription. For an idle pending read, use an AbortSignal to interrupt it. Streams are status views, not event replay. They remain local and cannot detect another process's commits or recover a crashed run.

Run statuses are `running`, `completed`, `failed`, `cancelled`. Task statuses are `waiting`, `running`, `completed`, `cached`, `failed`, `outside`, `blocked`, `cancelled`. `waitingFor` lists currently unsettled selected task dependencies; `outside` is not in the regeneration scope. Cached tasks are settled, not executed. `ctx.step()` is an activity helper, not a durable nested task or checkpoint. `setActivity` should be awaited; concurrent activity calls are not a supported ordering contract yet.

Callbacks are local, best-effort and emitted after state persistence. Each callback receives its own detached snapshot. Async callbacks are not awaited. Errors from observers are isolated. They are not suitable for triggering durable side effects. `consoleLogger` is a callback factory, not a required logger transport. Subscriptions remain installed over stop/start and are cleared on dispose; callers should unsubscribe when no longer needed.

## Error behavior

The preview uses ordinary `Error` messages for missing/unknown inputs, invalid graph keys, missing flows, pipeline mismatches, stale results, revision conflicts, invalid JSON and admission errors. Cancellation rejects with an abort-related error. Stable typed error codes are a roadmap item. Consumers should not rely on exact error text for production control flow. Runtime schemas are optional planned functionality; TypeScript annotations do not validate untrusted JSON.
