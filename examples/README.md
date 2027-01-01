# Runnable examples

All examples use the same public fluent API as a consumer would. They import the local source entry point so they can run before publication. In your project import from `recomputio` instead. No API keys or network calls are required.

| Recipe                      | What to observe                                                          |
| --------------------------- | ------------------------------------------------------------------------ |
| `01-hello-world`            | Standalone pipeline with no inputs and a scalar output.                  |
| `02-inputs`                 | Required typed input and a real inferred default.                        |
| `03-output`                 | Final projection independent of internal tasks.                          |
| `04-incremental`            | Initial run, cache reuse, unchanged derived output, changed input.       |
| `05-selective-regeneration` | Force one language branch; German execution ID is unchanged.             |
| `06-field-dependencies`     | Title changes while tags depend only on content.                         |
| `07-persistence`            | Reload saved history from a new definition and JSON adapter.             |
| `08-live-status`            | Activity messages and waiting dependencies via a logger.                 |
| `09-container-lifecycle`    | Stopping one runtime leaves standalone execution unaffected.             |
| `10-cancellation`           | Pass `AbortSignal` to an async function and persist cancellation.        |
| `11-leader-election`        | Explicit-start container with simulated external election callbacks.     |
| `12-task-context`           | Context IDs, activity updates, `step`, and cooperative cancellation.     |
| `13-hypothetical-plan`      | Preview an input patch or scoped regeneration without side effects.      |
| `14-task-progress`          | Persist and observe measurable task progress without fake percentages.   |
| `15-run-progress`           | Sum declared task totals; undeclared tasks contribute one unit.          |
| `16-filtered-plan`          | Inspect selected outputs; stale unselected dependencies remain blocked.  |
| `17-run-watch`              | Saved run IDs, inferred wait result, and independent flow subscriptions. |
| `18-http-api`               | Real loopback HTTP startup, polling, two SSE clients, and validation.    |
| `19-sqlite-orchestration`   | Injected SQLite client, sequential tasks, durable events, and reopen.    |

Run `npm run example -- list`, `npm run example -- <name>` or `npm run example -- all`.

The separate `playground.ts` simulates a realistic multilingual news graph. Run `npm run example:verbose` for task transitions, `npm run test:playground` for the fast assertions, or `npm run example:persist -- --fast` followed by `npm run example:resume -- --fast` for a two-process persistence demonstration.

`news.ts` remains a legacy reference-API fixture used by existing compile-time tests; new examples should use the fluent API.

## HTTP API

Run `npm run example:api` to keep the server listening at `http://127.0.0.1:3000`.
The implementation is in [`http-api.ts`](http-api.ts); `18-http-api` starts it on an
ephemeral port, verifies requests, and shuts it down automatically.

```sh
curl -X POST http://127.0.0.1:3000/runs -H "Content-Type: application/json" -d '{"text":"hello"}'
# Use the returned runId in independent requests:
curl http://127.0.0.1:3000/runs/RUN_ID
curl -N http://127.0.0.1:3000/runs/RUN_ID/events
```

POST returns HTTP 202 only after the initial run status is saved. The GET endpoint
reads persisted task/activity/progress state. Each SSE connection has its own
abortable watcher; disconnecting leaves the run executing. Reconnecting reads the
latest snapshot, including terminal status, rather than replaying missed events.
The example honors response backpressure and bounds request bodies to 16 KiB.

This is a local, in-memory demo with simulated work and no framework dependency.
Restart loses its data. It has no authentication or tenant isolation; add those
at the application boundary before exposing it beyond loopback. Status includes
task errors and activity messages, so apply application-specific redaction.
Serialized startup can wait behind earlier runs; this is not a background job queue.

## Guidelines for new recipes

- One concept per short recipe. Prefer 10-40 lines of actual code.
- Use brief English comments explaining _why_ a step matters, expected behavior, and any important caveat. Do not explain obvious JavaScript syntax.
- Show the expected output or a small assertion. Do not hide all useful behavior in helpers.
- Keep examples deterministic and offline. Use fake providers and controlled promises; never require paid credentials.
- Ensure the recipe is discovered by the example runner and passes in `npm run test:all`.
- For advanced topics, add a clearly marked planned example to the roadmap instead of calling an unimplemented API in runnable code.
