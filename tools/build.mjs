import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const source = fileURLToPath(new URL('../ui/src/', import.meta.url));
const dist = fileURLToPath(new URL('../ui/dist/', import.meta.url));
const tsc = process.env.TSC_PATH ?? fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
const identity = spawnSync(process.execPath, [tsc, '--version'], { cwd: root, encoding: 'utf8' });
if (identity.status !== 0 || identity.stdout.trim() !== 'Version 5.8.3') {
  console.error('Install TypeScript 5.8.3 or set TSC_PATH to its existing bin/tsc.');
  process.exit(1);
}
mkdirSync(dist, { recursive: true });
const build = spawnSync(process.execPath, [tsc, '--strict', '--target', 'ES2022', '--module', 'nodenext', '--outDir', dist, ...['compare.mts','drift.mts','repair.mts'].map(name => source + name)], { cwd: root, stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);
for (const [from, to] of [['page.mjs','index.mjs'],['page.css','page.css'],['sample.mjs','sample.mjs']]) copyFileSync(source + from, dist + to);

copyFileSync(fileURLToPath(new URL('./verify-github-attempt.mjs', import.meta.url)), dist + 'verify-github-attempt.mjs');
const fixture = JSON.parse(readFileSync(new URL('./fixtures/nodejs-coverage-attempt.json', import.meta.url), 'utf8'));
writeFileSync(dist + 'nodejs-coverage-attempt.mjs', 'export default ' + JSON.stringify(fixture, null, 2) + ';\n');
