import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareReports, parseReport } from '../ui/src/compare.mts';
import {
  normalizeBootReport,
  parseArgs,
  main,
  MAX_INPUT_BYTES,
} from './normalize-boot-report.mjs';

const COMMIT = 'a'.repeat(40);
const TC = 'node-24.1.0:win32-x64';
const SECRET_PATH = 'C:\\Users\\\\Example\\secret-dir\\app';
const SECRET_LOG = 'TOKEN=DEMO-ONLY /home/example/.ssh/id_rsa';

function raw(overrides = {}) {
  return {
    schemaVersion: 1,
    source: { commit: COMMIT, tree: 'b'.repeat(40), dirty: false },
    plannedSuites: [
      { name: 'unit', command: `node ${SECRET_PATH}\\run.js`, cwd: SECRET_PATH, evidenceScope: 'x' },
      { name: 'lint', command: 'npm run lint', cwd: SECRET_PATH, evidenceScope: 'x' },
      { name: 'e2e', command: 'npm run e2e', cwd: SECRET_PATH, evidenceScope: 'x' },
    ],
    suites: [
      { name: 'unit', status: 'passed', exitCode: 0, command: 'c', cwd: SECRET_PATH, log: SECRET_LOG },
      { name: 'lint', status: 'failed', exitCode: 2, command: 'c', cwd: SECRET_PATH, log: SECRET_LOG },
    ],
    status: 'running',
    extra: { path: SECRET_PATH },
    ...overrides,
  };
}

test('emits only the contract fields and redacts paths, commands, logs', () => {
  const out = normalizeBootReport(raw(), TC);
  assert.deepEqual(out, {
    schemaVersion: 1,
    commit: COMMIT,
    toolchain: TC,
    planned: ['unit', 'lint', 'e2e'],
    results: [
      { id: 'unit', status: 'passed' },
      { id: 'lint', status: 'failed' },
    ],
  });
  const text = JSON.stringify(out);
  for (const leak of ['secret-dir', 'hunter2', '.ssh', 'npm run', 'Users', 'tree']) {
    assert.ok(!text.includes(leak), `leaked ${leak}`);
  }
});

test('missing check stays missing, never becomes a result', () => {
  const out = normalizeBootReport(raw(), TC);
  assert.ok(out.planned.includes('e2e'));
  assert.ok(!out.results.some((r) => r.id === 'e2e'));
  const cmp = compareReports(out, out);
  assert.equal(cmp.rows.find((r) => r.id === 'e2e').kind, 'unverified');
  assert.equal(cmp.rows.find((r) => r.id === 'e2e').base, 'missing');
});

test('a failed aggregate must not normalize to a false green', () => {
  const plan = [{ name: 'unit' }];
  const suites = [{ name: 'unit', status: 'passed', exitCode: 0 }];
  assert.throws(() => normalizeBootReport(raw({ plannedSuites: plan, suites, status: 'failed' }), TC), /aggregate status/);
  assert.throws(() => normalizeBootReport(raw({ plannedSuites: plan, suites: [], status: 'passed' }), TC), /aggregate status/);
  assert.doesNotThrow(() => normalizeBootReport(raw({ plannedSuites: plan, suites, status: 'passed' }), TC));
});

test('status mapping: pass needs exit 0, fail needs nonzero exit, others skip', () => {
  const mk = (status, exitCode) =>
    normalizeBootReport(
      raw({ suites: [{ name: 'unit', status, exitCode }] }),
      TC,
    ).results[0].status;
  assert.equal(mk('passed', 0), 'passed');
  assert.equal(mk('passed', 1), 'skipped');
  assert.equal(mk('passed', null), 'skipped');
  assert.equal(mk('failed', 1), 'failed');
  assert.equal(mk('failed', 0), 'skipped');
  assert.equal(mk('failed', undefined), 'skipped');
  assert.equal(mk('failed', '1'), 'skipped');
  assert.equal(mk('incomplete_skips', 0), 'skipped');
  assert.equal(mk('incomplete_no_tests', 0), 'skipped');
  assert.equal(mk('timeout', 124), 'skipped');
});

test('unknown or unrun statuses are rejected', () => {
  for (const s of ['running', 'unrun', 'pending', 'ok', '', 'PASSED']) {
    assert.throws(
      () => normalizeBootReport(raw({ suites: [{ name: 'unit', status: s, exitCode: 0 }] }), TC),
      /unknown status/,
    );
  }
  assert.throws(
    () => normalizeBootReport(raw({ suites: [{ name: 'unit', exitCode: 0 }] }), TC),
    /status must be a string/,
  );
});

test('no double counting: duplicate suite results and duplicate plan names are rejected', () => {
  const dup = { name: 'unit', status: 'passed', exitCode: 0 };
  assert.throws(() => normalizeBootReport(raw({ suites: [dup, dup] }), TC), /duplicate result/);
  assert.throws(
    () => normalizeBootReport(raw({ plannedSuites: [{ name: 'unit' }, { name: 'unit' }] }), TC),
    /duplicate name/,
  );
});

test('unplanned results and invalid IDs are rejected', () => {
  assert.throws(
    () => normalizeBootReport(raw({ suites: [{ name: 'other', status: 'passed', exitCode: 0 }] }), TC),
    /not in the plan/,
  );
  for (const bad of ['', '-x', '../etc', 'a b', 'a\\b', 'x'.repeat(129), 5]) {
    assert.throws(() => normalizeBootReport(raw({ plannedSuites: [{ name: bad }], suites: [] }), TC));
  }
});

test('plan must be nonempty and at most 2000', () => {
  assert.throws(() => normalizeBootReport(raw({ plannedSuites: [], suites: [] }), TC), /non-empty/);
  const many = Array.from({ length: 2001 }, (_, i) => ({ name: `t${i}` }));
  assert.throws(() => normalizeBootReport(raw({ plannedSuites: many, suites: [] }), TC), /exceeds 2000/);
  const ok = Array.from({ length: 2000 }, (_, i) => ({ name: `t${i}` }));
  assert.equal(normalizeBootReport(raw({ plannedSuites: ok, suites: [] }), TC).planned.length, 2000);
});

test('wrong format: schemaVersion, commit, dirty, shapes', () => {
  assert.throws(() => normalizeBootReport(raw({ schemaVersion: 2 }), TC), /schemaVersion/);
  assert.throws(() => normalizeBootReport(raw({ source: { commit: 'ABC', dirty: false } }), TC), /commit/);
  assert.throws(
    () => normalizeBootReport(raw({ source: { commit: 'A'.repeat(40), dirty: false } }), TC),
    /commit/,
  );
  assert.throws(() => normalizeBootReport(raw({ source: { commit: COMMIT, dirty: true } }), TC), /dirty/);
  assert.throws(() => normalizeBootReport(raw({ source: { commit: COMMIT } }), TC), /dirty/);
  assert.throws(() => normalizeBootReport(raw({ suites: {} }), TC), /suites/);
  assert.throws(() => normalizeBootReport([], TC), /object/);
  assert.throws(() => normalizeBootReport(null, TC), /object/);
  assert.equal(normalizeBootReport(raw({ source: { commit: 'c'.repeat(64), dirty: false } }), TC).commit.length, 64);
});

test('toolchain must be explicit and portable', () => {
  for (const bad of [undefined, null, '', 'has space', 'C:\\x', '..', 'a/../b', 'x'.repeat(121), '-lead', 'a\nb']) {
    assert.throws(() => normalizeBootReport(raw(), bad), /toolchain/);
  }
  assert.equal(normalizeBootReport(raw(), 'x'.repeat(120)).toolchain.length, 120);
});

test('parseArgs is strict', () => {
  assert.deepEqual(parseArgs(['in.json', '--toolchain', TC]), { input: 'in.json', toolchain: TC });
  assert.deepEqual(parseArgs(['--toolchain', TC, 'in.json']), { input: 'in.json', toolchain: TC });
  assert.throws(() => parseArgs(['in.json']), /usage/);
  assert.throws(() => parseArgs(['--toolchain', TC]), /usage/);
  assert.throws(() => parseArgs(['in.json', '--toolchain']), /usage/);
  assert.throws(() => parseArgs(['in.json', 'two.json', '--toolchain', TC]), /usage/);
  assert.throws(() => parseArgs(['in.json', '--toolchain', TC, '--other']), /usage/);
  assert.throws(() => parseArgs(['in.json', '--toolchain', 'bad value']), /toolchain/);
});

test('main reads a bounded file and returns one JSON document', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nbr-test-'));
  try {
    const ok = join(dir, 'raw.json');
    writeFileSync(ok, JSON.stringify(raw()));
    const out = main([ok, '--toolchain', TC]);
    assert.ok(out.endsWith('\n'));
    assert.equal(JSON.parse(out).commit, COMMIT);
    assert.ok(!out.includes('secret-dir'));

    const big = join(dir, 'big.json');
    writeFileSync(big, Buffer.alloc(MAX_INPUT_BYTES + 1, 0x20));
    assert.throws(() => main([big, '--toolchain', TC]), /4 MiB/);

    const bad = join(dir, 'bad.json');
    writeFileSync(bad, '{not json');
    assert.throws(() => main([bad, '--toolchain', TC]), /not valid JSON/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
