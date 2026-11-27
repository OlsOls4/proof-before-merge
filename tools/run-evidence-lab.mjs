import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Run only on your own reviewed Proof Before Merge checkout. The check commands
// below are fixed; imported evidence never controls them.
const [mode, checkout, ...extra] = process.argv.slice(2);
if (!['baseline', 'candidate-omit', 'rerun'].includes(mode) || !checkout || extra.length) {
  console.error('Usage: node tools/run-evidence-lab.mjs baseline|candidate-omit|rerun <reviewed-checkout>');
  process.exit(2);
}
const cwd = resolve(checkout);
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
if (git('status', '--porcelain', '--untracked-files=all') !== '') {
  throw new Error('Use a clean reviewed checkout so the test inputs match its commit.');
}
const commit = git('rev-parse', 'HEAD');
if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new Error('Invalid checkout commit');
const toolchain = `evidence-lab-v1/${process.platform}-${process.arch}/node-${process.versions.node}`;
const checks = [
  { id: 'proof/compare-contract', path: 'ui/src/compare.test.mjs' },
  { id: 'proof/report-adapter', path: 'tools/normalize-boot-report.test.mjs' },
];
for (const { path } of checks) {
  if (!existsSync(resolve(cwd, path))) throw new Error('Not a Proof Before Merge checkout: missing ' + path);
  git('ls-files', '--error-unmatch', '--', path);
}
const run = (check) => {
  const child = spawnSync(process.execPath, ['--test', '--test-reporter=tap', check.path], { cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
  if (child.error || child.signal || (child.status !== 0 && child.status !== 1)) {
    throw new Error('No usable test result for ' + check.id);
  }
  const tap = child.stdout.toString('utf8');
  const count = Number(/^# tests (\d+)\s*$/m.exec(tap)?.[1] ?? 0);
  if (!count || /^# (?:cancelled|skipped|todo) [1-9]\d*\s*$/m.test(tap)) {
    throw new Error('Incomplete test process for ' + check.id);
  }
  const status = child.status === 0 ? 'passed' : 'failed';
  console.error(`${check.id}: ${status} (${count} tests)`);
  return { id: check.id, status };
};
const chosen = mode === 'rerun' ? checks.slice(1) : mode === 'candidate-omit' ? checks.slice(0, 1) : checks;
if (mode === 'candidate-omit') console.error('Controlled omission: proof/report-adapter was deliberately not run.');
const results = chosen.map(run);
const report = mode === 'rerun'
  ? { schemaVersion: 1, kind: 'targeted-rerun', candidateCommit: commit, toolchain, results }
  : { schemaVersion: 1, commit, toolchain, planned: checks.map(check => check.id), results };
console.log(JSON.stringify(report, null, 2));