# Architecture

## Domain model

A pipeline is a reusable code definition. A container binds multiple pipelines to an isolated runtime and shared storage. A standalone pipeline creates a lazy private runtime. A flow is a durable instance with inputs, optional business key, and current execution pointers. A run is one refresh/regeneration attempt. An execution is an immutable historical task result with exact resolved values and upstream execution IDs. Storage contains JSON data, never executable JavaScript. Pipeline functions must be registered again on restart.

```text
Fluent definition (typed, reusable)
  |-- standalone binding --> private Runtime --> Storage
  |-- container binding  --> shared Runtime  --> Storage
                                |
                         Execution engine
                                |
                         Flow / Run / Execution
```

## Modules

| Module           | Responsibility                                                                   |
| ---------------- | -------------------------------------------------------------------------------- |
| `fluent.ts`      | Input descriptors, immutable builder, result projection, standalone/bound API.   |
| `container.ts`   | Typed registry, shared runtime, registry-level lookup and status.                |
| `runtime.ts`     | Local execution admission, active operations, cancellation and status observers. |
| `engine.ts`      | Flow state, execution planning, dependency resolution, run commits and lineage.  |
| `pipeline.ts`    | Legacy reference API retained for regression coverage.                           |
| `types.ts`       | Persisted data and task context contracts.                                       |
| `storage.ts`     | Adapter interface, memory and single-writer JSON implementations.                |
| `fingerprint.ts` | Canonical JSON and deterministic dependency hashes.                              |
| `logger.ts`      | Optional transition-only console observer.                                       |

## Type system

`Ref<T>` carries output information. Fluent `task()` accumulates literal keys and inferred `Awaited` results; dependencies may be a tuple of keys or typed selector callback. `output()` infers the final projection separately from task results. A container preserves registry types and returns a discriminated union for unknown execution IDs. TypeScript cannot validate stored JSON; there are justified internal casts at runtime boundaries. Optional schemas, storage versioning and migration policies are release blockers for a production-safe API.

## Execution and lifecycle

Tasks are registered in topological order. Fingerprints include explicit task version and resolved dependency values. Refresh visits all tasks; forced regeneration selects a root and optionally descendants. Cached children use selected dependency values rather than parent's execution ID, so unchanged content stops propagation. The preview is sequential and fail-fast. Partial runs reject missing/stale ancestors. The read-only plan reports conditional descendants and can isolate selected outputs; omitted stale dependencies are reported as blocking rather than executed.

The runtime tracks admitted operations, each with an AbortController. Standalone and container calls use the same engine. `pause` rejects new execution; graceful stop waits for admitted operations and cancel signals them. Cooperative checks prevent new descendants and cancelled task output commits. Persisted state remains readable. There is no forced interruption, worker queue, cross-process claim or automatic crash recovery. Convenience run calls are serialized within one binding; direct flow operations rely on optimistic revision checks. This is not sufficient for distributed leader exclusivity.

## Persistence

The optional orchestration adapter boundary is separate from the aggregate
flow storage above. `OrchestrationAdapter` owns generic jobs, claimed tasks,
heartbeats, retry metadata, cancellation state, task results and durable
events, while an embedding application may keep its own database as canonical
state. The core runner depends only on this interface. The supplied SQLite
adapter receives an existing client and creates namespaced tables; it does not
introduce a database dependency into the core or encode a client domain.

`SequentialRunner` is intentionally single-worker. It atomically claims one
runnable task, sends cooperative cancellation through an `AbortSignal`, and
uses bounded `maxAttempts` plus `retryAfter`. A heartbeat older than the
recovery threshold is recovered as retryable work when attempts remain, as
cancelled when cancellation was already requested, or as permanent failure
otherwise. Completion and failure writes are idempotent, and durable
events use stable IDs. Task dependencies are stored as IDs and checked during
claiming; the runner waits until a future retry is due. Job status is derived
from terminal task state. `runner.cancel()` is cooperative, and external
provider calls are not exactly-once.

Adapters return detached records and compare expected revisions on save. The prototype stores one aggregate per flow, including run/task snapshots and execution history. JSON uses temporary files and rename, with a queue per adapter instance; it is not a multi-process or crash-durable database. Business-key lookup and historical lookup currently scan records. Future drivers require indexed lookup, atomic unique claims, explicit format upgrades and transactional append/current-pointer commits. History is immutable during normal execution; retention/deletion policies remain open.

## Observability and security

Status callbacks are emitted only after persistence, with detached snapshots. The local bus is scoped by runtime and pipeline. It is not durable event delivery. Do not expose arbitrary execution IDs to unauthenticated clients; tenant isolation, authorization, sensitive-data redaction and retention must be explicit. Never serialize executable code or secrets intentionally. Storage, event delivery and scheduling remain separate adapter concerns. Automatic AI spending must be opt-in.

`startRun` reuses the convenience execution path and resolves startup on its first committed status notification. The returned local handle keeps the completion promise and stable run ID; it does not add a queue or recovery mechanism. Flow/run callbacks filter the runtime bus. Async status iterators subscribe before loading storage and compare flow revisions to reconcile concurrent commits with the initial read. Each iterator buffers at most one latest snapshot, terminates on terminal run status or abort, and removes its subscription in cleanup. Persisted status can be read after restart, but local promises and subscriptions cannot be restored.
