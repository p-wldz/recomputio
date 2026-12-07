import type { RunRecord } from './types.js';

/** Create a status observer that prints task transitions, activities, and measurable progress. */
export function consoleLogger(write: (message: string) => void = console.log) {
  const previous = new Map<string, string>();

  return (run: RunRecord) => {
    for (const task of run.tasks) {
      const key = `${run.id}:${task.key}`;
      const detail = [
        task.activity,
        task.progress &&
          `${task.progress.completed}/${task.progress.total}${task.progress.message ? `: ${task.progress.message}` : ''}`,
        task.waitingFor.length ? `Waiting for ${task.waitingFor.join(', ')}` : undefined,
      ]
        .filter((value) => value !== undefined)
        .join(' | ');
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
