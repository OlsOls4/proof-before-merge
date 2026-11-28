import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
copyFileSync(fileURLToPath(new URL('./audit-github-attempt.mjs', import.meta.url)), dist + 'audit-github-attempt.mjs');
// Lazy-loaded modules generated from the single fixture files; not copied into source.
// The replay and the observed job coverage read every prior and later job record from these
// modules, so refuse to generate one whose job pages are not the full captured set.
for (const name of ['vscode-exact-rerun', 'vscode-stale-must-reject']) {
  const fixture = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
  for (const key of ['priorJobs', 'laterJobs']) {
    const pages = fixture[key];
    const complete = Array.isArray(pages) && pages.length > 0
      && pages.every((p) => Array.isArray(p?.jobs) && p.total_count === pages[0].total_count)
      && pages.reduce((n, p) => n + p.jobs.length, 0) === pages[0].total_count;
    if (!complete) {
      console.error(`tools/fixtures/${name}.json: ${key} is not the complete set of captured job records.`);
      process.exit(1);
    }
  }
  writeFileSync(dist + name + '.mjs', 'export default ' + JSON.stringify(fixture) + ';\n');
}
// Earlier builds generated this module for the retired Node.js example. Remove only that exact
// file from incremental output; its source fixture stays in tools/fixtures for tests.
rmSync(dist + 'nodejs-coverage-attempt.mjs', { force: true });
