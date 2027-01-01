# Recomputio Roadmap

## Product direction

Recomputio is a TypeScript-first, persistent incremental execution library for long-lived derived data. AI is a primary use case, not a requirement. It is not an agent framework, hosted service, queue system, or replacement for an AI SDK.

The core product promise is: **Define once. Persist everything. Recompute only what changed.**

The canonical example is a multilingual news article: multiple source documents produce an English article; English tags and independent translations depend on it; each translation has its own tags. A user can recover the entire flow from an old tag execution ID, regenerate just the Polish branch, or update sources and refresh all affected outputs. No user-defined output interfaces, manual migrations, paid AI calls in tests, or unsafe user-side casts should be necessary.

## Current baseline

Implemented in 0.2.0: immutable fluent builder, required/defaulted inputs without placeholders, dependency key autocomplete and selectors, custom synchronous output projection, standalone run and runDetailed, optional container with isolated lifecycle, business-keyed refresh, typed registry loading, memory/JSON persistence, execution/run/history lookup, fingerprinting and early cutoff, read-only planning, freshness checks, persisted task status and activities, local status subscriptions, persisted-startup run handles, flow/run status streams, HTTP/SSE demo, console status logger, cooperative cancellation, explicit-start leader simulation, eighteen runnable recipes and the multilingual playground.

Current limitations: the fluent engine remains sequential and serialized per binding; the new generic orchestration runner is also intentionally single-worker. JSON is single-writer, fluent lookups are unindexed, and there is no atomic cross-runtime business-key uniqueness, validated historical schema layer, distributed scheduling, typed domain event payloads, or overrides. The orchestration boundary includes an injected-client SQLite adapter, but there is no bundled SQLite driver or full client integration. The reference builder remains a compatibility export. Do not present proposals below as implemented.

## How to use this roadmap

Each work item has an ID, priority, behavior, proposed API and acceptance criteria. APIs are proposals unless already documented in the README. Agents should implement one coherent item at a time, add regression and type tests, update documentation and record verification results. Prefer small changes. Do not introduce a new runtime or dependency solely to complete a checklist.

See `docs/specification.md` for detailed contracts, edge cases, scenarios and example APIs; `docs/agent-workflow.md` for handoff instructions.

## P0: establish a reliable local engine

| ID      | Work item                                                      | Status                                                                                                 | Depends on      |
| ------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------- |
| CORE-01 | Inferred public types and typed registry                       | Implemented baseline; extend tests                                                                     | None            |
| CORE-02 | Graph validation and stable identity                           | Implemented baseline; hardening remains                                                                | CORE-01         |
| CORE-03 | Incremental execution and strict freshness                     | Implemented baseline; policy coverage remains                                                          | CORE-02         |
| CORE-04 | Complete planning and regeneration policies                    | Partial: hypothetical inputs, scoped planning and work estimates                                       | CORE-03         |
| DATA-01 | Versioned persistent record format and validation              | Planned                                                                                                | CORE-02         |
| DATA-02 | History, lineage, overrides and restoration                    | Partial                                                                                                | DATA-01         |
| DATA-03 | Durable storage contract and indexed lookups                   | Planned                                                                                                | DATA-01         |
| RUN-01  | Accurate live task status and run lifecycle                    | Partial: status, progress, local handles and streams                                                   | CORE-03         |
| RUN-02  | Parallel execution, cancellation and retry                     | Partial: bounded retry/recovery/cancellation in sequential adapter runner; parallelism remains planned | RUN-01, DATA-03 |
| API-01  | Fluent public contract, standalone and custom output hardening | Partial: baseline implemented                                                                          | CORE-01         |
| API-02  | Business-key identity and atomic upsert                        | Partial: per-binding lookup                                                                            | DATA-03         |
| LIFE-01 | Container lifecycle and ownership                              | Partial: local runtime implemented                                                                     | RUN-02          |
| DX-01   | Runnable examples, simulations and strict checks               | Implemented baseline                                                                                   | CORE-03         |

### API-01: fluent public contract and final projection

**Goal:** Keep simple cases as simple as ordinary async function calls, while preserving all history and advanced controls. The primary API is `definePipeline(id, { inputs })`, chained `.task(key, config)`, optional `.output(mapper)`, `.build()`, then `pipeline.run(inputs)`. Do not require a container, repeated task names, placeholder values or an explicit output interface. The input declarations must support required inputs (`input<T>()`), real defaults (`input(value)`), no inputs, and future optional runtime schemas. Do not infer an input type from arbitrary later calls to `run`: TypeScript must know it when the graph is constructed.

**Implementation:** Strengthen the immutable builder against mutable definitions/default descriptors and false inference for dynamic keys. Provide exported `InferInputs`, `InferTasks`, `InferOutput` utilities, typed context, consistent public return types and type-safe errors. Ensure no-input pipelines reject unexpected fields and default-only pipelines accept omitted input objects. Decide whether defaulted inputs may be reset by explicit undefined; the current JSON contract rejects undefined. Support dependency aliases and nested selectors without casts in consuming code. Keep custom output mapping synchronous, pure, terminal, and separate from task history. All intermediate tasks execute even if not included in the final projection; demand-driven output selection is a separate planned policy. Add clear diagnostics when a mapper fails or results are stale. A mapper error must not erase successful executions. Document a migration path from the legacy reference builder; avoid maintaining two execution engines.

**Acceptance criteria:** Positive and negative compile-time tests against built package declarations cover required/defaulted/no inputs, async and sync tasks, wrong keys, duplicate nodes, selector types, scalar and nested output shapes, long chains, branching from a reusable builder, registry narrowing after a raw database ID, and all standalone/container entry points. Runtime tests show mapping changes do not trigger provider calls and incompatible graph changes are reported. New examples use fluent API and brief explanatory comments; legacy fixtures remain clearly marked.

### API-02: business keys and run convenience

`pipeline.run(inputs, { key })` atomically creates or refreshes the flow identified by `(namespace, pipelineId, businessKey)`. Without a key, create a new flow. A repeated unchanged input set invokes zero tasks. Full run inputs replace declared values, including defaults, whereas `flow.setInputs` patches. `runDetailed` returns results, IDs and accurate stats; add duration, failure information and optional metadata without changing the simple `run` return. `create` only persists; explicit `loadByKey` resolves an existing flow. Current lookup scans records and serializes within a single binding; implement adapter-level uniqueness and claims before claiming distributed safety. Use conflict policies (`reject`, `queue`, or coalesce only when semantics are proven). Do not silently merge incompatible requests. Test concurrent key creation, repeated key calls, cancellation before admission, input mutations during execution, namespace isolation, same key in distinct pipelines, restart, and exact history retention.

### LIFE-01: container lifecycle and ownership

**Goal:** A container is an execution scope, not DI and not a global singleton. Reusable pipeline definitions may have standalone bindings and multiple container bindings simultaneously. Container storage/configuration takes precedence for its binding, without mutating the definition. Allow different groups of workers with separate lifecycle, budgets, and concurrency.

**Current baseline:** `createContainer({ pipelines, storage?, autoStart? })`, lazy start by default, explicit `autoStart: false` for leader-only workers, `start`, `pause`, `resume`, graceful/cancel `stop`, `dispose`, local status and registered flow lookup. Stopping rejects new execution while preserving history; cancellation is cooperative and no external side effect can be undone.

**Remaining work:** Define a resource ownership contract for adapters (created internally vs borrowed client); initialize/migrate once, release subscriptions and timers, and close only owned resources. Handle concurrent `start/stop/dispose` safely with a serialized state machine and idempotent operations. Add shutdown timeout with explicit outcome; support drain (finish current task, leave remaining run durably recoverable) and force-detach only with fencing. Do not claim JavaScript promises can be forcibly killed. Add `startRun` handles and admission policies that survive restarts; ensure queued operations cannot silently run after leadership changes. For leader integrations use external acquisition/revocation callbacks; require atomic lease renewal and fencing token validation on every persisted commit, and document idempotency for provider side effects. Do not implement a custom distributed election protocol by default.

**Acceptance criteria:** Two containers bind the same definition; stop A cannot stop B or standalone. Followers reject execution before acquisition and after revocation. Graceful stop settles admitted work; cancel passes the signal, prevents new task starts and rejects stale commits. Non-cooperative task behavior and timeout outcome are explicit. Read-only access remains available independently of execution. Caller-owned clients remain open. Controlled-promise tests cover overlapping lifecycle calls, paused/queued work, cancellation before/during commit and lost lease. Add local leader simulation and real adapter integration tests separately.

### CORE-01: TypeScript as a product feature

Infer outputs using `Awaited<ReturnType<execute>>`, infer callback arguments from dependency references and preserve literal pipeline IDs and output aliases. Keep optional runtime schemas separate from static inference. Provide type utilities for frontend consumers, typed history, event payloads and branded IDs where practical. Never make callers repeat an output type. Test synchronous and asynchronous tasks, nested selectors, unions, nullable values, dynamic factories, wrong keys and incorrect overrides. Test registry unions after loading an untyped database ID. No public `any` or misleading claims that an arbitrary ID encodes its type.

### CORE-02: graph and definition identity

Distinguish stable task IDs, public output aliases, flow IDs, run IDs and execution IDs. Support internal nodes not exported as outputs. Detect duplicate IDs, foreign references, invalid alias mappings and cycles; definitions are immutable after build. Changing an alias should not destroy historical task identity. Introduce explicit versioning for task implementation and pipeline shape. Do not hash function source as a substitute for declared dependencies. Add tests for invalid graph definitions and compatible graph evolution.

### CORE-03: recomputation and freshness

Use canonical dependency values and task versions in fingerprints. Refresh unchanged flows with zero task calls. Force a selected root, then recompute only descendants whose inputs changed. Field-level selectors must avoid invalidation when an unrelated field changes. Preserve historical executions and unaffected IDs. Reject partial regeneration with missing or stale upstream dependencies by default. Keep `get()` as a documented last-known read, `getFresh()` as a checked read and `requireResults()` as a complete current snapshot. Test that a stale child cannot masquerade as current after a parent update.

### CORE-04: planning and explicit policies

`flow.plan({ inputs })` accepts a partial hypothetical input patch without mutation or task calls. `flow.plan({ from, cascade })` also previews the scope and ancestor requirements of selective regeneration: the target is `forced`, selected descendants are `conditional`, unavailable unselected ancestors make selected tasks `blocked`, and other tasks are `outside`. `flow.plan({ only })` previews selected outputs without forcing them; unselected stale dependencies block the selected task. Conflicting `from`/`only` and `only`/`cascade` options are rejected. Remaining work: definite reusable/executable estimates and justified request estimates. An unchanged upstream result may still stop propagation. Keep testing plan accuracy, side-effect freedom and missing upstream state.

### DATA-01: persisted format and runtime safety

Version storage envelopes independently from task output schemas. Validate IDs, revisions, references, status enums and JSON compatibility on read. Support optional Standard Schema validators and explicit migrations for old output shapes. With no schema, document the trusted internal cast and use task/schema versions to prevent unsafe reuse. Do not claim compile-time types guarantee runtime data. Automatically upgrade supported formats; reject unknown newer formats without destructive writes. Test old fixtures, malformed data and round trips.

### DATA-02: lineage and editing

Keep execution history immutable, including exact resolved inputs, upstream execution IDs, task version, output hash, timestamps and provenance. Add typed `override`, `removeOverride`, `restoreResult` and snapshot APIs. Overrides are durable and must not be silently replaced by refresh; explicitly define how upstream changes affect an override. Distinguish restoring historical state from regenerating under current code. Full historical flow snapshots require a revision manifest, not just walking ancestors. Test old execution lookup after several reruns, override isolation and rollback with zero calls when matching data is available.

### DATA-03: persistence contract

Design storage operations around atomic commits and indexed lookup by flow, business key, node, run and execution ID. Avoid full-flow rewrites in database drivers. Support optimistic revision checks, immutable execution append and current-pointer update in one commit. JSON should use atomic replace and cleanup of temporary files, documented single-writer limits, corruption errors and safe format upgrades. Provide a reusable adapter compliance suite. Test collisions, detached snapshots, aborted writes, stale revisions and restart behavior.

### RUN-01: execution observability

Expose exact current task names, activities, waiting dependencies, queued reasons, errors and timestamps. **Primary UX is what is running now, not a misleading percentage.** Current callbacks, persisted status, task-local progress, and aggregated `run.progress` are implemented. `task({ progress: { total } })` declares a known task total, `ctx.progress.increment(message?, amount?)` advances it by one or more completed units, and a task without a declaration weighs one. Successful task completion settles a declared total even when the task never reports progress. `ctx.progress.setTotal(total)` supports dynamic totals; `ctx.reportProgress({ completed, total, message? })` remains available for batches. Progress is persisted independently from activity and validates measurable safe-integer counts. Implemented local handles: `pipeline.startRun(inputs, options?)` saves the initial status before returning IDs, `wait()` preserves the mapped output type, and `getStatus()`/`onStatus()`/`watch()` remain scoped to that run. Loaded flows support `onStatus(callback, { runId? })` and `watch(runId, { signal? })`. Streams reconcile revisions across initial reads, coalesce slow consumers, and stop on terminal status or abort. The HTTP example separates POST startup, GET polling, and GET SSE. Remaining work: regeneration handles and graph snapshots. `run.getStatus()` should include actual running tasks and blocked dependencies, `run.getGraph()` should expose stable node IDs and edges for React Flow/CLI, and `run.watch({ signal })` should stream an initial persisted snapshot followed by updates until terminal state. `pipeline.startRun(inputs)` must durably register the run ID before returning a handle; `run.wait()` returns the inferred final output (not just run metadata). `flow.startRegeneration` should have equivalent semantics. No lost updates between initial read and subscribing: use ordered sequence/replay or snapshot reconciliation. Distinguish queued, blocked, retrying, cached, skipped, failed and cancelled states; distinguish flow readiness from a specific run. `ctx.step` currently reports an activity; future nested step timelines must record actual start/end/failure and never imply checkpoint semantics unless explicitly implemented. For concurrent tasks, track per-task activities independently and coalesce frequent persistence updates. Provide run-level and global active summaries with timings, optional weights and accurate settled counts. If work is conditionally skipped by fingerprinting, settle it without charging an execution count. Persist status independently from local listeners. Track each run separately from flow readiness. Local handles are implemented; startup waits for preceding serialized runs and does not provide durable queueing or crash recovery. Add optional `ctx.reportUsage` and cancellation signal. Do not invent progress for opaque SDK calls. Test transition ordering, observer isolation and completed/cached/blocked status.

### RUN-02: scheduling inside one process

Execute independent tasks concurrently with configurable limits; never start a child before its required inputs settle. Serialize state commits or use atomic adapter transactions. Define fail-fast versus continue-independent-branches policies. Retry only eligible failures with bounded attempts; cancellation is cooperative through AbortSignal. Recover interrupted runs without silently repeating external side effects. Never promise exactly-once provider calls. Test deterministic concurrency, retries, cancellation, failure isolation and recovery using controlled promises instead of wall-clock sleeps.

### DX-01: developer experience

Maintain a categorized examples catalog and commented short recipes (one concept each, usually 10-40 lines). Comments explain why a line matters, expected results, cache behavior, and lifecycle caveats, not basic syntax. Each example must compile and execute without paid APIs; use deterministic assertions and optional human-friendly verbose output. Add recipes for parallel execution, retries, manual overrides, rollback, no-input sources, runtime schema validation, scheduler triggers, cross-flow dependencies, multiple containers, and real adapter persistence only when implemented. Keep README quick start minimal and the complete implemented API index accurate; planned methods belong in roadmap/specification, not the API reference. Add concise JSDoc for public methods, parameter semantics, return values and failure cases where useful; avoid redundant comments. Verify generated `.d.ts` exposes useful IDE hover text. Add npm package consumer smoke tests and examples checked against public exports.

Maintain zero-key deterministic examples and a verbose news playground with live status, activity descriptions, call counts, historical IDs and planning output. Provide scripts for fast simulation, persisted simulation, resume in a new process and all tests. Add real OpenAI integration as a separately installed opt-in example, not a core dependency. Run type tests against the public entry point and built declarations. Keep README examples executable or tested. Apply Prettier, ESLint and strict TypeScript to code and tests. CI must verify the packaged artifact, not just source files.

## P1: production storage and events

| ID       | Work item                                        | Depends on        |
| -------- | ------------------------------------------------ | ----------------- |
| STORE-01 | Shared adapter compliance suite                  | DATA-03           |
| STORE-02 | SQLite adapter                                   | STORE-01          |
| STORE-03 | MongoDB adapter                                  | STORE-01          |
| STORE-04 | Redis adapter                                    | STORE-01          |
| EVENT-01 | Typed engine/pipeline/flow/task subscriptions    | RUN-01            |
| EVENT-02 | Durable delivery and replay                      | EVENT-01, DATA-03 |
| OPS-01   | Lifecycle and multiple engine instances          | EVENT-01, RUN-02  |
| OPS-02   | Retention, export/import, isolation and security | DATA-03           |

### STORE-01 through STORE-04

Provide optional packages, never bundled database drivers. Accept an existing client or configuration and define ownership/close behavior. Initialize tables, collections, indexes and internal migrations automatically, with a documented initialization command for restricted environments. SQLite requires transactional commits and migration locking; MongoDB must document replica-set/transaction requirements and document size limits; Redis must use atomic operations, durable configuration, no unintended TTL or eviction, and clear failure modes. All adapters pass the same compliance tests, including historical ID lookup after restart. Test database drivers using real isolated test services; do not mock transaction correctness.

### EVENT-01 and EVENT-02

Current `onStatus` is a local snapshot subscription at container, pipeline, flow and run scope. Abortable flow/run status streams are implemented with snapshot reconciliation and bounded coalescing; typed domain events below remain planned. Add typed lifecycle events rather than forcing consumers to diff snapshots: `flow:created`, `input:changed`, `run:started`, `run:completed`, `run:failed`, `run:cancelled`, `task:started`, `task:completed`, `task:outputChanged`, `task:cached`, `task:invalidated`, `task:failed`, `task:overridden`, and `task:restored`. A pipeline listener should narrow `event.output` by its task key; a task listener should infer its exact output type. Add flow/run scoping, unsubscribe, and cleanup. `task:completed` can occur with identical output; `task:outputChanged` fires only on actual canonical change. Use sanitized metadata by default; raw output is explicitly requested. Observer errors (sync and async) must not alter successful task commits. Test unsubscribe, reentrant observers, callback exceptions, no notification before commit and event sequencing.

Provide strongly typed listeners with unsubscribe at engine, pipeline, flow, run and task scope. A completed event is different from an output-changed event. Support AsyncIterable status updates with cancellation, initial snapshot and termination. Emit only after persistence commits. Separate local notifications from durable delivery; introduce event IDs, ordered per-flow sequence, replay and transactional outbox where supported. Handle duplicate and out-of-order events; observers must not fail successful tasks. No implicit global singleton.

### OPS-01 and OPS-02

Explicit start/stop, idempotent initialization and safe shutdown. Storage, event bus and scheduler remain separate contracts. For multiple processes, require appropriate adapter capability, atomic claims, leases and fencing; reject unsupported combinations. Provide export/import preserving IDs and lineage, retention policies with referential integrity, deletion, tenant namespaces and authorization guidance. Avoid logging raw prompts and sensitive outputs by default. Document at-rest encryption responsibility and access controls.

## P2: reactive execution and integration

| ID       | Work item                                             | Depends on       |
| -------- | ----------------------------------------------------- | ---------------- |
| REACT-01 | Opt-in auto-refresh, debounce and budgets             | RUN-02, EVENT-01 |
| REACT-02 | Typed external sources, file/value dependencies       | CORE-04, DATA-01 |
| REACT-03 | Event triggers, scheduling and durable queue adapters | EVENT-02, OPS-01 |
| REACT-04 | Cross-flow dependencies                               | REACT-03         |
| AI-01    | Provider usage metrics and optional integrations      | RUN-01           |
| DX-02    | Graph inspector, CLI and devtools                     | RUN-01, EVENT-01 |

### REACT-01 through REACT-04

**REACT-01: auto-refresh.** Opt-in `autoRefresh` at pipeline/container/flow scope. Updating input marks results stale; coalesce bursts per flow with bounded debounce, schedule one refresh using the latest committed revision, and cancel or replan if the container stops. Distinguish explicit manual runs from automatic triggers. Budget limits and a maximum rate must prevent runaway AI spending. Test five rapid updates result in one refresh, unchanged values result in zero provider calls, and disabling automatic execution prevents scheduling.

**REACT-02: external sources.** Proposed `.source('sources', { fetch, refreshInterval? })` is a typed root that refreshes data from the outside world. Infer its output from `fetch`. Compare canonical content or an explicit stable version; a fetch that returns identical data does not trigger dependent AI work. Support file/value/model/prompt dependencies without scanning arbitrary closure state. Define polling errors, backoff, TTL, missing files and stale-read policy. Ordinary root tasks remain cached unless explicitly forced. No automatic network access by default.

**REACT-03: triggers and schedulers.** Typed business events (e.g. `news.sources.updated`) resolve a specific authorized flow/key and schedule an update. Distinguish observer events from commands. Event IDs provide deduplication, not exactly-once external effects. Introduce scheduler contract with inline/local implementations, then optional BullMQ or existing queue integration. Persist due jobs, retry policy and claim state; restart must recover due work. Local intervals stop with the container and cannot survive process downtime. Provide CRON timezone/DST semantics and avoid cross-container duplicate schedules. Test retry, deduplication, stop/restart and lost lease with controlled clocks.

**REACT-04: cross-flow dependencies.** A reference binds a source pipeline plus a concrete source flow/business key and task output/selector. Store upstream flow/execution IDs, projected fingerprints and version metadata. Detect cross-flow cycles before scheduling and use bounded propagation to avoid feedback loops. Regenerating a source branch only affects registered downstream dependents if their projection changes. Test missing sources, deleted revisions, tenant mismatch, unchanged output and cycle rejection. Do not run arbitrary pipeline chains without a defined ownership policy.

Keep automatic spending disabled by default. Coalesce updates, deduplicate event IDs, support rate and cost limits, and route a typed event to a specific authorized flow. External sources infer results from `fetch`; compare fetched content, not timestamps alone. Support explicit file contents, version values and model parameters as dependencies. Schedulers should integrate with existing queue infrastructure rather than requiring a hosted platform. Local timers do not survive process downtime; durable scheduling requires persistent jobs, retries and recovery. Cross-flow references must identify a specific source instance, validate compatibility, prevent cycles, and preserve lineage across flows. Test unrelated changes, repeated events and disabled triggers.

### AI-01 and DX-02

Record usage supplied by provider adapters, never estimate billing as exact. Include model, input/output/cache tokens and optional price metadata. Provide a dry-run cost range, accounting for conditional descendants. CLI/devtools should show graph edges, current execution, status timeline, reason for invalidation and historical lineage; expose data safely for React Flow/SSE without adding frontend dependencies to core.

## Release gate (REL-01)

Implemented locally: Changesets version PR workflow, changelog baseline, npm metadata,
Windows/Linux CI configuration, installed-tarball runtime/declaration checks, and
manual OIDC publication gated by CI and an `npm` environment. See
`docs/releasing.md` for the process. Owner setup, registry ownership, first
publication, and hosted CI execution remain unverified; REL-01 is not complete.

- Confirm exact npm name and scope ownership; choose a distinct name if unavailable.
- Verify current supported Node.js and TypeScript versions and compatible dependency versions. Do not upgrade Node major versions without approval.
- Install dependencies, generate and commit the lockfile, use `npm ci` in CI, run lint/format/type/runtime/playground checks and pack inspection on Windows and Linux.
- Verify public exports and declarations from a consumer fixture; add package metadata, license ownership, changelog and documentation links.
- Configure protected GitHub release environment, npm Trusted Publishing and authorized first-publication bootstrap. No automatic publication from untrusted PRs.
- Benchmark the news scenario against Mastra, Workglow, Taskflow and relevant typed graph libraries. Compare required infrastructure, code complexity, cold/warm calls, persisted lookup and type inference. Do not assert market uniqueness without verification.

## Suggested next assignments

1. **Type/API agent:** API-01, declaration consumer tests, JSDoc and inference hardening.
2. **Persistence agent:** DATA-01 and DATA-03, then API-02 atomic uniqueness. Agree on storage contracts before delegating drivers.
3. **Runtime agent:** RUN-02 and LIFE-01 using controlled promises; coordinate with persistence before parallel commits.
4. **Observability agent:** RUN-01 and EVENT-01, then durable EVENT-02 after the storage contract.
5. **Adapter agents:** implement STORE-02/03/04 independently only after STORE-01 compliance suite is accepted.
6. **Reactive agent:** REACT-01 through REACT-04 after durable execution/lifecycle prerequisites.
7. **DX/release agent:** DX-01, CI, package consumer tests and REL-01. Keep all examples, comments and docs in English.

Do not claim a roadmap item complete until its acceptance tests run. Record unresolved blockers in `docs/verification.md`.
