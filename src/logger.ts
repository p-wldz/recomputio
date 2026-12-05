import type { RunRecord } from './types.js';

/** Create a status observer that prints only task transitions and activities. */
export function consoleLogger(write: (message: string) => void = console.log) {
  const previous = new Map<string, string>();

  return (run: RunRecord) => {
    for (const task of run.tasks) {
      const key = `${run.id}:${task.key}`;
      const detail =
        task.activity ??
        (task.waitingFor.length ? `Waiting for ${task.waitingFor.join(', ')}` : '');
      const line = `${task.status.padEnd(10)} ${task.name}${detail ? ` | ${detail}` : ''}`;

      if (previous.get(key) !== line) {
        write(line);
        previous.set(key, line);
      }
    }

    if (run.status !== 'running') {
      write(`Run ${run.id}: ${run.status}`);
      for (const task of run.tasks) {
        previous.delete(`${run.id}:${task.key}`);
      }
    }
  };
}
