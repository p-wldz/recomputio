# Agent workflow (Codex and Claude Code)

`AGENTS.md` is the canonical instruction file and is discovered by Codex. `CLAUDE.md` imports it for Claude Code. Do not duplicate rules across agent-specific files. Read the README, roadmap and relevant specification sections before editing code.

## Start a task

1. Select one roadmap item and verify its prerequisites and current status against the source and tests.
2. Inspect the relevant code, not the entire repository or generated output. State the intended API and acceptance criteria before changing a public contract.
3. Implement a small, complete change. Add both runtime regressions and compile-time positive/negative cases where applicable. Use deterministic fake providers.
4. Run the narrow tests, then `npm run test:all`, `npm run format`, `npm run check` and `npm pack --dry-run` when dependencies are available. Report missing tools and failed checks accurately.
5. Update README, architecture and roadmap status; write an ADR for substantial design changes. Keep all prose and code in English.
6. Leave a handoff with changed files, verified behavior, remaining gaps and recommended next task. Do not commit, push, publish or add unrelated dependencies without approval.

## Suggested agent assignments

- Type system agent: CORE-01 and public declaration consumer tests.
- Core correctness agent: CORE-03/04, stale policies and execution planning.
- Persistence agent: DATA-01/03 and adapter compliance design. Coordinate shared contracts before implementing separate drivers.
- Observability agent: RUN-01 and EVENT-01 after status types stabilize.
- Documentation/release agent: DX-01, CI, examples, package metadata and REL-01.

Avoid parallel work on the same public types, engine implementation or persistence contract. Independent storage adapters may be developed in parallel only after the shared contract and conformance suite are fixed.

## Example Codex prompt

> Read AGENTS.md, ROADMAP.md, docs/specification.md and docs/agent-workflow.md. Implement CORE-04 only, preserving the existing inferred public API. Add regression tests using the multilingual news scenario and update documentation. Run available verification commands; report blockers. Do not commit, push or publish.

## Codex configuration

The repository needs no special agent plugin or global configuration. Codex reads root `AGENTS.md` automatically when working in this repository. Local personal model, sandbox and approval settings remain user-owned. Do not commit credentials or override the user's execution permissions. The `.codex/README.md` file documents this choice; no unverified config keys are shipped.
