import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { test } from 'node:test';

test('release gate requires consumed changesets, matching lockfile and versioned notes', async () => {
  await mkdir('.recomputio', { recursive: true });
  const directory = await mkdtemp(resolve('.recomputio/release-check-'));
  await mkdir(join(directory, '.changeset'));
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({ name: 'recomputio', version: '0.3.0' }),
  );
  const lock = { version: '0.3.0', packages: { '': { version: '0.3.0' } } };
  await writeFile(join(directory, 'package-lock.json'), JSON.stringify(lock));
  await writeFile(join(directory, 'CHANGELOG.md'), '# Changelog\r\n\r\n## 0.3.0\r\n');

  function check() {
    return spawnSync(process.execPath, [resolve('scripts/check-release.mjs')], {
      cwd: directory,
      encoding: 'utf8',
    });
  }

  assert.equal(check().status, 0);
  await writeFile(join(directory, 'CHANGELOG.md'), '# Changelog\n\n## 0.2.0\n');
  assert.match(check().stderr, /generated changelog entry/);
  await writeFile(join(directory, 'CHANGELOG.md'), '# Changelog\n\n## 0.3.0\n');
  lock.version = '0.2.0';
  await writeFile(join(directory, 'package-lock.json'), JSON.stringify(lock));
  assert.match(check().stderr, /Lockfile version must match/);
  lock.version = '0.3.0';
  await writeFile(join(directory, 'package-lock.json'), JSON.stringify(lock));
  await writeFile(
    join(directory, '.changeset/pending.md'),
    "---\n'recomputio': patch\n---\nFix.\n",
  );
  assert.match(check().stderr, /Merge the Changesets version PR/);
});
