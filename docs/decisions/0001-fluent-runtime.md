# ADR 0001: Fluent pipeline definitions and optional execution scopes

Status: accepted for the 0.2 preview.

## Context

The initial reference API required separate variables for every input/task and repeated output aliases. That preserved inference but created boilerplate. Users also need both quick standalone execution and worker/leader lifecycle management, without a global singleton.

## Decision

Use an immutable accumulating fluent builder. Explicit required input type witnesses or real defaults define input types. Infer task and mapped pipeline output types from functions. A built definition exposes `run()` and lazy standalone state; a container independently binds definitions to shared runtime/storage. Internally both reuse the same execution engine. Business keys identify persistent flow instances. Final output is a synchronous projection, not an execution. Preserve intermediate results and lineage. Use cooperative cancellation and explicit admission; distributed claims remain separate.

## Consequences

Literal graph keys enable autocomplete and prevent forward dependencies. Definitions with dynamic keys require runtime checks. The preview retains the legacy API for regression tests. Container bindings ignore standalone storage in favor of their own. Changing mapper code does not invalidate task results. Local lifecycle cannot guarantee distributed exclusivity. Advanced claims, adapter versioning, and safe recovery are required before a stable production release.
