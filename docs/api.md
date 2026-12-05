# Public API contracts

The README is the main API index. This page clarifies behavior that matters for integrators.

## Inference and graph construction

`definePipeline()` preserves literal pipeline IDs. `input<T>()` is a type witness, not a runtime validator. Defaults are cloned at use time. The fluent task method accumulates previous node keys and awaited output types; selectors infer the projected result. Unknown/duplicate keys and invalid dependencies should be rejected at compile time for literal definitions, with runtime checks for JavaScript consumers. Dynamic keys cannot give precise autocomplete without a static union.

A task's `name` is only display metadata. Its key is persisted identity; its `version` is part of the fingerprint. Renaming or changing semantics without a version is unsafe for existing data. There is no function-source hashing. Do not capture external mutable data without representing it in dependencies or forcing regeneration.

`.output()` is terminal in the builder and receives a complete fresh task result map. The return type is inferred across standalone and bound pipelines, typed flow loading and container registry unions. It must be synchronous and JSON-compatible. Side effects in mappers are unsupported; the mapper may execute multiple times. Historical snapshots of a final mapper are not stored. Changing the mapper reconstructs a result from current intermediate data.

## Run and flow contracts

- `run` creates a new flow unless a `key` is supplied. A keyed call looks up the owning pipeline's business key, replaces all declared input values (including resolved defaults), then refreshes.
- `runDetailed` also returns the stable IDs and executed/reused counts. These are task counts, not AI requests or monetary cost.
- `create` does not execute. Explicit flow reads and mutations can occur while a container is paused or stopped. The execution lifecycle is not a security boundary.
- `refresh` walks registered tasks and reuses matching dependency fingerprints. `regenerate` forces exactly one target and optionally incrementally visits descendants. It refuses missing/stale required ancestors.
- `get`, `getResults`, and `requireExecution` read last-known state. `getFresh` returns undefined for a conservative stale/missing determination. `requireResults` and `getOutput` reject if any registered result is not fresh.
- `getHistory` and `getExecution` return detached persisted data. Loading an old execution ID does not restore its old flow revision. It returns the current owning flow.
- A failed or cancelled run may have saved earlier successful task outputs. No rollback is implicit. A failed mapper does not invalidate successfully completed tasks.

## Lifecycle and concurrency

Standalone and container-bound execution use the same internal engine with separate runtime admission. The first runtime execution auto-starts unless the container opts out. `pause` rejects new admission, not active work. Graceful stop waits for admitted runs; cancel sends the signal to all admitted operations and waits for completion. Cancellation checks occur between tasks and before committing a task result. Cancellation cannot undo external side effects. If a task never settles, shutdown can wait indefinitely.

Definitions are reusable and bindings have separate state. Container storage overrides standalone storage. Supplying the same external storage object intentionally shares data, not lifecycle. Do not run the same logical flow concurrently across containers without appropriate claims and fencing; these are planned. The current per-binding serialization covers convenience create/run calls, not cross-binding or direct flow calls. Optimistic revision checks detect conflicting writes, but are not a distributed lock.

## Local observability

Run statuses are `running`, `completed`, `failed`, `cancelled`. Task statuses are `waiting`, `running`, `completed`, `cached`, `failed`, `outside`, `blocked`, `cancelled`. `waitingFor` lists currently unsettled selected task dependencies; `outside` is not in the regeneration scope. Cached tasks are settled, not executed. `ctx.step()` is an activity helper, not a durable nested task or checkpoint. `setActivity` should be awaited; concurrent activity calls are not a supported ordering contract yet.

Callbacks are local, best-effort and emitted after state persistence. Each callback receives its own detached snapshot. Async callbacks are not awaited. Errors from observers are isolated. They are not suitable for triggering durable side effects. `consoleLogger` is a callback factory, not a required logger transport. Subscriptions remain installed over stop/start and are cleared on dispose; callers should unsubscribe when no longer needed.

## Error behavior

The preview uses ordinary `Error` messages for missing/unknown inputs, invalid graph keys, missing flows, pipeline mismatches, stale results, revision conflicts, invalid JSON and admission errors. Cancellation rejects with an abort-related error. Stable typed error codes are a roadmap item. Consumers should not rely on exact error text for production control flow. Runtime schemas are optional planned functionality; TypeScript annotations do not validate untrusted JSON.
