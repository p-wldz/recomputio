# Runnable examples

All examples use the same public fluent API as a consumer would. They import the local source entry point so they can run before publication. In your project import from `recomputio` instead. No API keys or network calls are required.

| Recipe                      | What to observe                                                         |
| --------------------------- | ----------------------------------------------------------------------- |
| `01-hello-world`            | Standalone pipeline with no inputs and a scalar output.                 |
| `02-inputs`                 | Required typed input and a real inferred default.                       |
| `03-output`                 | Final projection independent of internal tasks.                         |
| `04-incremental`            | Initial run, cache reuse, unchanged derived output, changed input.      |
| `05-selective-regeneration` | Force one language branch; German execution ID is unchanged.            |
| `06-field-dependencies`     | Title changes while tags depend only on content.                        |
| `07-persistence`            | Reload saved history from a new definition and JSON adapter.            |
| `08-live-status`            | Activity messages and waiting dependencies via a logger.                |
| `09-container-lifecycle`    | Stopping one runtime leaves standalone execution unaffected.            |
| `10-cancellation`           | Pass `AbortSignal` to an async function and persist cancellation.       |
| `11-leader-election`        | Explicit-start container with simulated external election callbacks.    |
| `12-task-context`           | Context IDs, activity updates, `step`, and cooperative cancellation.    |
| `13-hypothetical-plan`      | Preview an input patch or scoped regeneration without side effects.     |
| `14-task-progress`          | Persist and observe measurable task progress without fake percentages.  |
| `15-run-progress`           | Sum declared task totals; undeclared tasks contribute one unit.         |
| `16-filtered-plan`          | Inspect selected outputs; stale unselected dependencies remain blocked. |

Run `npm run example -- list`, `npm run example -- <name>` or `npm run example -- all`.

The separate `playground.ts` simulates a realistic multilingual news graph. Run `npm run example:verbose` for task transitions, `npm run test:playground` for the fast assertions, or `npm run example:persist -- --fast` followed by `npm run example:resume -- --fast` for a two-process persistence demonstration.

`news.ts` remains a legacy reference-API fixture used by existing compile-time tests; new examples should use the fluent API.

## Guidelines for new recipes

- One concept per short recipe. Prefer 10-40 lines of actual code.
- Use brief English comments explaining _why_ a step matters, expected behavior, and any important caveat. Do not explain obvious JavaScript syntax.
- Show the expected output or a small assertion. Do not hide all useful behavior in helpers.
- Keep examples deterministic and offline. Use fake providers and controlled promises; never require paid credentials.
- Ensure the recipe is discovered by the example runner and passes in `npm run test:all`.
- For advanced topics, add a clearly marked planned example to the roadmap instead of calling an unimplemented API in runnable code.
