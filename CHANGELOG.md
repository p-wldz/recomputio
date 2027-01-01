# Changelog

## 0.5.0

### Minor Changes

- 4382b08: Add a generic optional orchestration adapter boundary with memory and injected-client SQLite implementations, bounded task retries, stale-task recovery, cooperative cancellation, heartbeats, and durable idempotent events/results.

## 0.4.0

### Minor Changes

- 62d5de2: Expose typed `work` estimates on read-only plan items so consumers can distinguish reusable, executable, conditional, blocked and outside tasks without parsing reason text.

## 0.3.0

### Minor Changes

- f19a0c7: Add read-only plans filtered to selected task outputs.
- feff6ed: Add startRun handles with inferred output, saved startup IDs, persisted status reads,
  scoped callbacks, and abortable status streams. Add flow/run subscriptions and a
  local HTTP example with separate startup, polling, and SSE endpoints.
- 9e1a3e8: Add batched task-progress increments and settle declared task progress when execution completes.

### Patch Changes

- 2c34888: Include the changelog and npm repository metadata, and verify installed package
  exports and inferred declarations before publication.

User-facing changes are collected in `.changeset/*.md`. The release PR updates
this file and the package version together. No npm release has been verified yet.

## Development baseline

The unpublished 0.2.0 preview introduced the fluent pipeline API, inferred inputs
and outputs, incremental execution, memory and JSON storage, execution history,
local status subscriptions, and cooperative container lifecycle controls.

Pending changes are described in the Changesets files; they are not published
release entries. See [the release guide](docs/releasing.md) for the first release.
