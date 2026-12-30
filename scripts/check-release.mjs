import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
const changelog = await readFile('CHANGELOG.md', 'utf8');
const pending = (await readdir('.changeset')).filter(
  (name) => name.endsWith('.md') && name !== 'README.md',
);

assert.equal(pending.length, 0, 'Merge the Changesets version PR before publishing.');
assert.equal(lock.version, manifest.version, 'Lockfile version must match package.json.');
assert.equal(lock.packages[''].version, manifest.version);
assert.ok(
  changelog.split(/\r?\n/).includes(`## ${manifest.version}`),
  'The package version must have a generated changelog entry.',
);
console.log(`Release metadata ready: ${manifest.name}@${manifest.version}`);
