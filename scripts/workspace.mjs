import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const task = process.argv[2];
if (!['build', 'test', 'type-check', 'pack:check'].includes(task)) throw new Error('Unknown workspace task');
const root = fileURLToPath(new URL('../packages/', import.meta.url));
const packages = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
if (!packages.length) throw new Error('No packages found');
for (const name of packages) {
  const cwd = join(root, name);
  const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  console.log(task, manifest.name);
  const run = (script) => {
    if (!manifest.scripts?.[script]) throw new Error(`Missing ${script} for ${name}`);
    execFileSync('pnpm', ['run', script], { cwd, stdio: 'inherit' });
  };
  if (task !== 'pack:check') {
    run(task);
    continue;
  }
  run('build');
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--offline', '--dry-run', '--ignore-scripts', '--json'], { cwd }));
  const files = new Set(pack.files.map((entry) => entry.path));
  for (const path of files) {
    if (!/^(?:LICENSE|README\.md|package\.json|dist\/[\w/-]+\.(?:js|d\.ts))$/.test(path)) {
      throw new Error(`Unexpected file in ${name}: ${path}`);
    }
  }
  for (const entry of Object.values(manifest.exports)) {
    for (const target of [entry.types, entry.import, entry.default]) {
      if (!target?.startsWith('./dist/') || !files.has(target.slice(2))) throw new Error(`Missing output for ${name}: ${target}`);
    }
  }
}
