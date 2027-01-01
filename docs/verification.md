# Verification report: 0.2.0 preview

## Local run observation verification (2026-12-30)

`npm.cmd run check` passed in an isolated copy of the selected PR contents:
ESLint, Prettier, compile-time tests, build, 26 runtime tests, the deterministic
playground, and all 18 recipes. The combined workspace also passed 27 tests,
including one from separate release tooling work.
Eight new runtime tests cover saved startup, admission and persistence failures,
mapped output errors, observer isolation, flow/run scoping, cancellation, late
watchers, and a delayed initial read racing with newer committed snapshots.
Positive and negative type checks cover standalone/container handles, inferred
mapped results, required inputs, watcher signals, and run IDs.

`npm.cmd run example:verbose`, `npm.cmd run example:persist`,
`npm.cmd run example:resume`, and `npm.cmd run example -- list` also passed.
The HTTP recipe passed again after adding SSE disconnect and request-size checks:
it exercises startup, polling, two independent streams, terminal delivery, invalid
JSON/input, missing runs, and HTTP 413 on an oversized body. No paid providers ran.

`npm.cmd pack --dry-run --cache .recomputio/npm-cache` listed the package contents.
Its first run reported that Husky could not write `.git/config`; repeating with
`HUSKY=0` passed without installing hooks. No package was published.
Live multi-process events, crash recovery, durable queueing, and production HTTP
authorization remain outside this implementation.

## REL-01 release tooling verification (2026-12-30)

The release branch is isolated from concurrent application changes. Dependencies
were installed successfully with npm ci on Windows, Node.js 22.16.0 and npm 10.9.2.
The isolated release branch passed npm run check (19 runtime tests and 16 recipes)
and npm run test:package. The original workspace also passed check, test:all, build, installed-package checks,
and verbose/persist/resume examples. Release guard regression tests cover pending
changesets, missing notes and mismatched lockfile versions. Changesets generated
0.3.0 and its changelog in an isolated copy without consuming the working changesets.

Hosted CI, npm ownership, protected environments, trusted publishing and actual
publication remain unverified. See [the release guide](releasing.md).

## Verified locally

Environment: Node.js 22.16.0, TypeScript 5.8.3, Windows. The compiler and Node type declarations were preinstalled.

Current workspace verification after CORE-04 filtered planning and RUN-01 task/run progress reporting: `npm.cmd run test:all`, `npm.cmd run check`, `npm.cmd run example:verbose`, `npm.cmd run example:persist`, and `npm.cmd run example:resume` passed on Windows. This includes 18 runtime tests, compile-time positive/negative tests, the deterministic playground, and all 16 recipes. `npm.cmd pack --dry-run` passed after access to the local npm cache and Git configuration was granted.

| Check                                    | Result                                                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `npm.cmd run check`                      | Passed: ESLint, Prettier, positive/negative TypeScript tests, 18 runtime tests, news playground, and 16 standalone recipes             |
| `npm.cmd run example:verbose`            | Passed: prints persisted task transitions and expected simulated call counts                                                           |
| `npm.cmd run example:persist`            | Passed: saves an original Polish tag execution ID in JSON                                                                              |
| `npm.cmd run example:resume`             | Passed: separate Node process restores the owning flow and performs zero simulated calls                                               |
| `npm.cmd pack --dry-run`                 | Passed: package contains built declarations and documented public files                                                                |
| `npm pack` and isolated package consumer | Passed: compiled against packaged `.d.ts`, rejected incorrect input type, executed actual package export and returned `{ number: 42 }` |

The multilingual playground asserted 8 initial calls, 0 unchanged, 2 for a changed Polish translation plus tags, 1 for an identical forced translation, and 8 after source update. No external AI calls were made. Additional runtime tests cover custom output mapping, defaults, business-key reuse, field-level early cutoff, immutable builder branches, registry lookup, local status events, isolated container lifecycle, cancellation and explicit leader admission.

## Not verified

The tracked lockfile is installed with npm ci. Local lint and formatting tools are available. Hosted Windows/Linux CI and npm ownership remain unverified; configure the owner-managed prerequisites in the release guide before publishing.

The prototype remains sequential and local. Heavy features are explicitly scoped in ROADMAP.md. The legacy reference API remains for compatibility and regression fixtures; new code should use the fluent API. The example storage directory is versioned separately to avoid reusing old demonstration task IDs.

## Optional orchestration adapter verification (2027-01-01)

The new memory-adapter tests cover atomic duplicate-claim prevention, explicit
retryability and bounded attempts, retry-after scheduling, durable failure
history, stale recovery events, queued and running cooperative cancellation,
dependency gating, job lifecycle status, a real in-memory SQLite database, and
idempotent result/completion-event persistence. The suite also covers dependency
cycle rejection, atomic task-batch rollback, persisted progress, cancellation
preserved through stale recovery, and a real child-process SQLite restart.
`npm.cmd run test:all`,
`npm.cmd run format:check`, `npm.cmd run lint`, and `npm.cmd run typecheck`
passed with 44 runtime tests. The injected-client SQLite adapter was exercised
against Node.js's built-in SQLite driver; Recomputio still intentionally has no
bundled database dependency. `npm.cmd run example:verbose`,
`npm.cmd run example:persist`, `npm.cmd run example:resume`, and
`npm.cmd run example -- all` also passed. No package was published.
