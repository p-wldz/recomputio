import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const root = process.cwd();
const npm = process.env.npm_execpath;
assert.ok(npm, 'Run this check through npm run test:package.');
await mkdir('.recomputio', { recursive: true });
const directory = await mkdtemp(resolve('.recomputio/package-check-'));

function runNpm(args, cwd = root) {
  return execFileSync(process.execPath, [npm, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, HUSKY: '0' },
  });
}

// Some npm versions still run prepare with --ignore-scripts. Husky can prefix stdout.
const packOutput = runNpm(['pack', '--json', '--ignore-scripts', '--pack-destination', directory]);
const [packed] = JSON.parse(packOutput.replace(/^HUSKY=0 skip install/, ''));
const files = packed.files.map(({ path }) => path);
for (const required of [
  'dist/index.js',
  'dist/index.d.ts',
  'README.md',
  'LICENSE',
  'CHANGELOG.md',
]) {
  assert.ok(files.includes(required), `Missing package file: ${required}`);
}
assert.ok(files.every((path) => !/^(src|tests|node_modules|\.github|\.recomputio)\//.test(path)));

await writeFile(join(directory, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
runNpm(
  [
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--package-lock=false',
    join(directory, packed.filename),
  ],
  directory,
);

// Reuse positive and negative API cases against the installed declarations.
const types = (await readFile('tests/fluent-types.ts', 'utf8')).replace(
  "'../src/index.js'",
  "'recomputio'",
);
await writeFile(join(directory, 'types.ts'), types);
const { compilerOptions } = JSON.parse(await readFile('tsconfig.json', 'utf8'));
await writeFile(
  join(directory, 'tsconfig.json'),
  JSON.stringify({ compilerOptions: { ...compilerOptions, noEmit: true }, files: ['types.ts'] }),
);
execFileSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', directory], {
  stdio: 'inherit',
});

await writeFile(
  join(directory, 'smoke.mjs'),
  `import assert from 'node:assert/strict';
import { definePipeline, input, jsonStorage } from 'recomputio';

let calls = 0;
const pipeline = definePipeline('consumer', {
  storage: jsonStorage('./storage'),
  inputs: { value: input() },
})
  .task('doubled', {
    dependencies: ['value'],
    execute: ({ value }) => {
      calls += 1;
      return value * 2;
    },
  })
  .output(({ doubled }) => ({ number: doubled }))
  .build();
assert.deepEqual(await pipeline.run({ value: 21 }, { key: 'answer' }), { number: 42 });
assert.deepEqual(await pipeline.run({ value: 21 }, { key: 'answer' }), { number: 42 });
assert.equal(calls, 1);
assert.deepEqual(await (await pipeline.loadByKey('answer')).getOutput(), { number: 42 });
`,
);
execFileSync(process.execPath, ['smoke.mjs'], { cwd: directory, stdio: 'inherit' });
console.log(
  `Package contents, installed runtime and declaration checks passed: ${packed.filename}`,
);
