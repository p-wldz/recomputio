# Recomputio agent instructions

Read README.md, ROADMAP.md and docs/architecture.md before changing public behavior. Read only relevant files. All code, comments, documentation and commits must be in English. Keep changes small and focused.

- Type inference is a product feature: infer outputs from execute, dependencies from references, and flow types from the registry. Never require users to repeat output interfaces or add casts.
- Keep runtime schemas optional but never pretend TypeScript validates persisted JSON. Use unknown at boundaries and document justified internal assertions.
- Preserve stable IDs, execution lineage and historical data. Do not silently overwrite history or run paid AI calls in tests.
- Keep core independent of provider SDKs and database clients. Storage adapters must initialize themselves and share contract tests.
- No global singleton. Separate storage, event delivery and scheduling. Automatic triggers must be opt-in.
- Add positive and negative compile-time tests for public API changes and runtime regression tests for behavior. Run check and build before claiming success. Update roadmap and documentation with actual status.
- Avoid unnecessary dependencies, broad refactors, generated files, and unsafe assertions. Follow ESLint and Prettier. Do not change Node major versions without approval.
- Use Conventional Commits, but do not commit, push or publish without explicit approval. Add a Changeset for public changes. Never invent verification results.

## Roadmap and verification

- Use the work item IDs in `ROADMAP.md` and the detailed behavior in `docs/specification.md`. Read `docs/agent-workflow.md` for Codex/Claude handoffs.
- Prefer a complete small implementation over an unfinished large feature. Treat proposed API examples as proposals, not existing functions.
- Preserve readable code: two-space indentation, one statement per line, blank lines between logical blocks, braces around control flow, and no compressed one-line functions. Format with the repository's Prettier configuration.
- Run `npm run test:all` for the core, type and simulation tests. Run `npm run example:verbose` to inspect task transitions and `npm run example:persist` followed by `npm run example:resume` to verify cross-process lookup.
- Never use a real paid AI provider in CI. Report which commands actually ran and which remain blocked.

## Public API and examples

- Prefer the fluent API (`definePipeline`, `input`, `task`, `output`, `build`) and standalone `run`. Containers are optional execution scopes, not mandatory DI. Keep the same core execution logic for both.
- Never make consumers use dummy input values, redundant output interfaces or casts. Include negative type tests for incorrect inputs, dependencies and task keys, and preserve mapped outputs through storage lookup.
- Public APIs need concise, useful English JSDoc explaining semantics and non-obvious errors. Keep code readable with braces, indentation and blank lines; avoid dense statements and over-commenting.
- Add small, focused, fully runnable examples in `examples/recipes`. Use brief English comments explaining what the example demonstrates, why the important lines matter, and expected results. Prefer 10-40 lines; no paid APIs or mandatory services. Keep the README API index and example catalog accurate.
- Lifecycle is not authorization or distributed locking. Do not claim forceful cancellation of arbitrary JS. Preserve isolation across standalone and container bindings.
- Use `npm run example -- list` and `npm run example -- all`. Update `examples/README.md` when adding recipes. Keep heavy or unverified features in ROADMAP.md with API proposals and acceptance criteria rather than placeholder implementation.
