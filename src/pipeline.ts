import type { Context, Pipeline, Ref, Refs, TaskDefinition, Values } from './types.js';

function ref<T>(
  owned: WeakSet<object>,
  key: string,
  kind: Ref['kind'],
  project: (value: unknown) => unknown = (value) => value,
): Ref<T> {
  const result: Ref<T> = {
    key,
    kind,
    project,
    select<U>(selector: (value: T) => U) {
      return ref<U>(owned, key, kind, (value) => selector(project(value) as T));
    },
  };

  owned.add(result);
  return Object.freeze(result);
}

export function createPipeline<const P extends string>(id: P) {
  const tasks: TaskDefinition[] = [];
  const owned = new WeakSet<object>();
  const roots = new WeakSet<object>();
  const inputKeys = new Set<string>();
  const keys = new Set<string>();

  function register(key: string) {
    if (!key || ['__proto__', 'constructor', 'prototype'].includes(key)) {
      throw new Error(`Invalid node key: ${key}`);
    }

    if (keys.has(key)) {
      throw new Error(`Duplicate node: ${key}`);
    }

    keys.add(key);
  }

  return {
    input<T>(key: string, _example: T): Ref<T> {
      register(key);
      inputKeys.add(key);

      const result = ref<T>(owned, key, 'input');
      roots.add(result);
      return result;
    },

    task<const D extends Refs, R>(config: {
      id: string;
      name?: string;
      version?: string;
      dependencies: D;
      execute: (deps: Values<D>, context: Context) => R;
    }): Ref<Awaited<R>> {
      for (const dep of Object.values(config.dependencies)) {
        if (!owned.has(dep)) {
          throw new Error(`Foreign dependency: ${dep.key}`);
        }
      }

      register(config.id);
      tasks.push({
        key: config.id,
        name: config.name ?? config.id,
        version: config.version ?? '1',
        deps: Object.freeze({ ...config.dependencies }),
        execute: (values, ctx) => config.execute(values as Values<D>, ctx),
      });

      const result = ref<Awaited<R>>(owned, config.id, 'task');
      roots.add(result);
      return result;
    },

    build<const I extends Refs, const O extends Refs>(config: {
      inputs: I;
      outputs: O;
    }): Pipeline<I, O, P> {
      for (const input of Object.values(config.inputs)) {
        if (!roots.has(input) || input.kind !== 'input') {
          throw new Error('Invalid input reference');
        }
      }

      const known = new Set(Object.values(config.inputs).map((input) => input.key));

      if (known.size !== Object.keys(config.inputs).length || known.size !== inputKeys.size) {
        throw new Error('Input mapping must include each input exactly once');
      }

      for (const task of tasks) {
        for (const dep of Object.values(task.deps)) {
          if (!known.has(dep.key)) {
            throw new Error(`Unknown or forward dependency: ${dep.key}`);
          }
        }

        known.add(task.key);
      }

      for (const output of Object.values(config.outputs)) {
        if (!roots.has(output) || !known.has(output.key) || output.kind !== 'task') {
          throw new Error(`Invalid output: ${output.key}`);
        }
      }

      return Object.freeze({
        id,
        inputs: Object.freeze({ ...config.inputs }),
        outputs: Object.freeze({ ...config.outputs }),
        tasks: Object.freeze(tasks.map((task) => Object.freeze({ ...task }))),
      });
    },
  };
}
