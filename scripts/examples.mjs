import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const directory = '.example-build/examples/recipes';
const files = readdirSync(directory)
  .filter((file) => file.endsWith('.js'))
  .sort();
const name = process.argv[2] ?? 'list';

if (name === 'list') {
  console.log(files.map((file) => file.replace(/\.js$/, '')).join('\n'));
} else {
  const selected =
    name === 'all'
      ? files
      : files.filter((file) => file.replace(/^\d+-|\.js$/g, '') === name || file === `${name}.js`);
  if (selected.length === 0) {
    throw new Error(`Unknown example: ${name}. Run npm run example -- list.`);
  }
  for (const file of selected) {
    console.log(`\n=== ${file} ===`);
    const result = spawnSync(process.execPath, [join(directory, file), ...process.argv.slice(3)], {
      stdio: 'inherit',
    });
    if (result.status !== 0) {
      process.exit(result.status ?? 1);
    }
  }
}
