import {
  memoryOrchestrationAdapter,
  SequentialRunner,
  type CreateTaskInput,
  type OrchestrationAdapter,
} from '../src/index.js';

const taskInput: CreateTaskInput = {
  key: 'work',
  dependsOn: ['prepare'],
  retryable: true,
  maxAttempts: 2,
};
const adapter: OrchestrationAdapter = memoryOrchestrationAdapter();
const runner = new SequentialRunner(adapter);
const nextRetry: Promise<Date | undefined> = adapter.nextRetryAt();

void taskInput;
void runner;
void nextRetry;

// @ts-expect-error dependency IDs are strings, not numbers.
const invalidTaskInput: CreateTaskInput = { key: 'invalid', dependsOn: [123] };

void invalidTaskInput;
