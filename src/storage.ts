import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { FlowRecord } from './types.js';

/** Adapters must return detached snapshots. Save must atomically compare revisions. */
export interface StorageAdapter {
  load(id: string): Promise<FlowRecord | undefined>;
  save(record: FlowRecord, expectedRevision: number | null): Promise<void>;
  list(): Promise<FlowRecord[]>;
}

export function memoryStorage(): StorageAdapter {
  const data = new Map<string, FlowRecord>();

  return {
    async load(id) {
      const value = data.get(id);
      return value && structuredClone(value);
    },

    async save(record, expected) {
      if ((data.get(record.id)?.revision ?? null) !== expected) {
        throw new Error('Revision conflict');
      }

      data.set(record.id, structuredClone(record));
    },

    async list() {
      return [...data.values()].map((value) => structuredClone(value));
    },
  };
}

/** Single-process adapter. Not safe for multiple writers in separate processes. */
export function jsonStorage(directory: string): StorageAdapter {
  const path = (id: string) => {
    if (!/^flow_[a-f0-9-]+$/.test(id)) {
      throw new Error('Invalid flow ID');
    }

    return join(directory, `${id}.json`);
  };

  const load = async (id: string): Promise<FlowRecord | undefined> => {
    try {
      return JSON.parse(await readFile(path(id), 'utf8')) as FlowRecord;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined;
      }

      throw error;
    }
  };

  let tail: Promise<unknown> = Promise.resolve();

  return {
    load,

    save(record, expected) {
      const snapshot = structuredClone(record);
      const operation = tail.then(async () => {
        await mkdir(directory, { recursive: true });

        if (((await load(snapshot.id))?.revision ?? null) !== expected) {
          throw new Error('Revision conflict');
        }

        const target = path(snapshot.id);
        const temp = `${target}.${randomUUID()}.tmp`;

        try {
          await writeFile(temp, JSON.stringify(snapshot, null, 2));
          await rename(temp, target);
        } finally {
          await rm(temp, { force: true });
        }
      });

      tail = operation.catch(() => undefined);
      return operation;
    },

    async list() {
      await mkdir(directory, { recursive: true });
      const files = await readdir(directory);
      const records = await Promise.all(
        files
          .filter((file) => /^flow_[a-f0-9-]+\.json$/.test(file))
          .map((file) => load(file.slice(0, -5))),
      );

      return records.filter((value): value is FlowRecord => value !== undefined);
    },
  };
}
