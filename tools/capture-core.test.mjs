import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CaptureError,
  LIMITS,
  analyzeCandidates,
  fetchCanonicalRun,
  fetchPair,
  fetchSuggestion,
  findCandidates,
  parseRunUrl,
  serializeBundle,
  serializeRunAudit,
  verifyBundle,
} from './capture-core.mjs';
import { auditAttempt } from './audit-github-attempt.mjs';
import { STAGED_FILES, SOURCE_DIR, buildImporter } from './build-importer.mjs';

const SHA = 'a'.repeat(40);
const RUN = 46116479043;
const API = `https://api.github.com/repos/microsoft/vscode/actions/runs/${RUN}`;
const TARGET = { owner: 'microsoft', repo: 'vscode', runId: RUN };
const NAME = 'Linux / Remote (integration)';

const runMeta = (attempt, extra = {}) => ({
  id: RUN,
  workflow_id: 7,
  run_attempt: attempt,
  head_sha: SHA,
  repository: { id: 99 },
  status: 'completed',
  run_started_at: `2026-01-01T0${attempt}:00:00Z`,
  ...extra,
});

const job = (id, name, attempt, conclusion, extra = {}) => ({
  id,
  run_id: RUN,
  run_attempt: attempt,
  head_sha: SHA,
  name,
  status: 'completed',
  conclusion,
  started_at: `2026-01-01T0${attempt}:01:00Z`,
  completed_at: `2026-01-01T0${attempt}:02:00Z`,
  ...extra,
});

const json = (body, init = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: init.status ?? 200, headers: init.headers ?? {} });

function makeFetch(routes) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options });
    const r = routes[url];
    return r === undefined ? json({}, { status: 404 }) : typeof r === 'function' ? r() : r;
  };
  fn.calls = calls;
  return fn;
}

function routesFor({ latest = 2, prior = [job(1, NAME, 1, 'failure')], later = [job(11, NAME, 2, 'success')] } = {}) {
  return {
    [API]: () => json(runMeta(latest)),
    [`${API}/attempts/1`]: () => json(runMeta(1)),
    [`${API}/attempts/2`]: () => json(runMeta(2)),
    [`${API}/attempts/1/jobs?per_page=100&page=1`]: () => json({ total_count: prior.length, jobs: prior }),
    [`${API}/attempts/2/jobs?per_page=100&page=1`]: () => json({ total_count: later.length, jobs: later }),
  };
}

async function rejection(promise) {
  try {
    await promise;
  } catch (e) {
    assert.ok(e instanceof CaptureError, 'expected CaptureError');
    return e;
  }
  return assert.fail('expected a rejection');
}

test('suggestion reads the run, then the previous and latest attempts, in five sequential requests', async () => {
  const f = makeFetch(routesFor());
  const { latest, pair } = await fetchSuggestion(TARGET, { fetch: f, headers: { accept: 'application/vnd.github+json' } });
  assert.equal(latest, 2);
  assert.deepEqual(
    f.calls.map((c) => c.url.slice(API.length)),
    ['', '/attempts/1', '/attempts/1/jobs?per_page=100&page=1', '/attempts/2', '/attempts/2/jobs?per_page=100&page=1'],
  );
  for (const c of f.calls) {
    assert.equal(c.options.method, 'GET');
    assert.equal(c.options.redirect, 'error');
    assert.deepEqual(Object.keys(c.options.headers), ['accept']);
  }
  assert.deepEqual(analyzeCandidates(pair), { candidates: [{ name: NAME, priorJobId: 1, laterJobId: 11 }], excluded: [] });
});

test('a run with one attempt gives no pair and makes no further request', async () => {
  const f = makeFetch(routesFor({ latest: 1 }));
  assert.deepEqual(await fetchSuggestion(TARGET, { fetch: f }), { latest: 1, pair: null });
  assert.equal(f.calls.length, 1);
});

test('latest attempt 3 suggests 2 and 3', async () => {
  const routes = routesFor({ latest: 3 });
  routes[`${API}/attempts/3`] = () => json(runMeta(3));
  routes[`${API}/attempts/3/jobs?per_page=100&page=1`] = () => json({ total_count: 1, jobs: [job(21, NAME, 3, 'success')] });
  routes[`${API}/attempts/2/jobs?per_page=100&page=1`] = () => json({ total_count: 1, jobs: [job(11, NAME, 2, 'failure')] });
  const { latest, pair } = await fetchSuggestion(TARGET, { fetch: makeFetch(routes) });
  assert.equal(latest, 3);
  assert.equal(pair.prior.run_attempt, 2);
  assert.equal(pair.later.run_attempt, 3);
});

test('canonical run mismatches fail closed', async () => {
  for (const body of [runMeta(2, { id: RUN + 1 }), runMeta('2'), runMeta(0), runMeta(2, { repository: {} }), [1]]) {
    await rejection(fetchCanonicalRun(TARGET, { fetch: makeFetch({ [API]: () => json(body) }) }));
  }
});

test('an attempt from a different repository fails closed', async () => {
  const routes = routesFor();
  routes[`${API}/attempts/2`] = () => json(runMeta(2, { repository: { id: 100 } }));
  assert.match((await rejection(fetchSuggestion(TARGET, { fetch: makeFetch(routes) }))).message, /different repository/);
});

test('a leading BOM, non-JSON and oversized bodies are refused', async () => {
  const one = (body) => fetchCanonicalRun(TARGET, { fetch: makeFetch({ [API]: body }) });
  assert.match((await rejection(one(() => json(`\uFEFF${JSON.stringify(runMeta(2))}`)))).message, /not JSON/);
  assert.match((await rejection(one(() => json('<html>')))).message, /not JSON/);
  assert.match((await rejection(one(() => json('{}', { headers: { 'content-length': String(LIMITS.maxBytes + 1) } })))).message, /size limit/);
  assert.match((await rejection(one(() => json(JSON.stringify({ filler: 'x'.repeat(LIMITS.maxBytes) }))))).message, /size limit/);
});

test('redirects, other statuses and thrown fetches fail closed with the host advice', async () => {
  const one = (body, opts = {}) => fetchCanonicalRun(TARGET, { fetch: makeFetch({ [API]: body }), ...opts });
  assert.match((await rejection(one(() => new Response(null, { status: 302, headers: { location: 'https://evil.invalid/' } })))).message, /redirect/);
  assert.match((await rejection(one(() => json({}, { status: 500 })))).message, /HTTP 500/);
  const thrown = await rejection(
    fetchCanonicalRun(TARGET, {
      fetch: async () => {
        throw new Error('secret');
      },
      networkAdvice: 'custom advice',
    }),
  );
  assert.equal(thrown.hint, 'custom advice');
  assert.ok(!thrown.message.includes('secret'));
});

test('rate limit hint uses the host advice and the reset header', async () => {
  const limited = () => json('x', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' } });
  const e = await rejection(fetchCanonicalRun(TARGET, { fetch: makeFetch({ [API]: limited }), rateLimitAdvice: ' Use the CLI.' }));
  assert.match(e.hint, /resets at 2027-01-15T08:00:00\.000Z\. Use the CLI\.$/);
  assert.ok(!/gh access/.test(e.hint));
});

test('stale, carried-forward, unfinished and malformed jobs are never candidates', async () => {
  const carried = { started_at: '2025-12-31T23:00:00Z', completed_at: '2025-12-31T23:01:00Z' };
  const cases = {
    'later job keeps the original id': { prior: [job(1, NAME, 1, 'failure')], later: [job(1, NAME, 2, 'success')] },
    'prior failure carried forward': { prior: [job(1, NAME, 1, 'failure', carried)], later: [job(11, NAME, 2, 'success')] },
    'later still failing': { prior: [job(1, NAME, 1, 'failure')], later: [job(11, NAME, 2, 'failure')] },
    'later not completed': { prior: [job(1, NAME, 1, 'failure')], later: [job(11, NAME, 2, null, { status: 'in_progress', completed_at: null })] },
    'later missing': { prior: [job(1, NAME, 1, 'failure')], later: [job(11, 'Other', 2, 'success')] },
    'malformed time': { prior: [job(1, NAME, 1, 'failure', { started_at: 'yesterday' })], later: [job(11, NAME, 2, 'success')] },
  };
  for (const [label, jobs] of Object.entries(cases)) {
    const pair = await fetchPair(TARGET, 1, 2, { fetch: makeFetch(routesFor(jobs)) });
    assert.deepEqual(findCandidates(pair), [], label);
  }
});

test('repeated names are listed as excluded and never offered', async () => {
  const jobs = {
    prior: [job(1, 'Dup', 1, 'failure'), job(2, 'Dup', 1, 'failure'), job(3, 'Solo', 1, 'failure')],
    later: [job(11, 'Dup', 2, 'success'), job(12, 'Solo', 2, 'success')],
  };
  const pair = await fetchPair(TARGET, 1, 2, { fetch: makeFetch(routesFor(jobs)) });
  const { candidates, excluded } = analyzeCandidates(pair);
  assert.deepEqual(candidates.map((c) => c.name), ['Solo']);
  assert.deepEqual(excluded, [{ name: 'Dup', priorCount: 2, laterCount: 1 }]);
});

test('several candidates are sorted by name and carry both job ids', async () => {
  const jobs = {
    prior: [job(1, 'B', 1, 'failure'), job(2, 'A', 1, 'failure')],
    later: [job(11, 'B', 2, 'success'), job(12, 'A', 2, 'success')],
  };
  const pair = await fetchPair(TARGET, 1, 2, { fetch: makeFetch(routesFor(jobs)) });
  assert.deepEqual(findCandidates(pair).map((c) => [c.name, c.priorJobId, c.laterJobId]), [['A', 2, 12], ['B', 1, 11]]);
});

test('pagination is complete or fails closed', async () => {
  const many = Array.from({ length: 120 }, (_, i) => job(1000 + i, `job ${i}`, 2, 'success'));
  const routes = routesFor();
  routes[`${API}/attempts/2/jobs?per_page=100&page=1`] = () => json({ total_count: 120, jobs: many.slice(0, 100) });
  routes[`${API}/attempts/2/jobs?per_page=100&page=2`] = () => json({ total_count: 120, jobs: many.slice(100) });
  assert.equal((await fetchPair(TARGET, 1, 2, { fetch: makeFetch(routes) })).laterJobs.length, 2);
  routes[`${API}/attempts/2/jobs?per_page=100&page=2`] = () => json({ total_count: 120, jobs: [] });
  assert.match((await rejection(fetchPair(TARGET, 1, 2, { fetch: makeFetch(routes) }))).message, /incomplete/);
});

test('serialization counts UTF-8 bytes including the newline', () => {
  const pair = { prior: {}, later: {}, priorJobs: [], laterJobs: [] };
  const base = new TextEncoder().encode(`${JSON.stringify({ ...pair, jobName: '' })}\n`).length;
  const fill = (n) => ({ ...pair, jobName: '\u00e9'.repeat(n) });
  const fits = Math.floor((1048576 - base) / 2);
  assert.equal(new TextEncoder().encode(serializeBundle(fill(fits))).length, base + 2 * fits);
  assert.throws(() => serializeBundle(fill(fits + 1)), /1048576-byte/);
});

test('the prepared bundle is accepted by the validator and URL parsing stays strict', async () => {
  const pair = await fetchPair(TARGET, 1, 2, { fetch: makeFetch(routesFor()) });
  const result = verifyBundle({ ...pair, jobName: NAME });
  assert.equal(result.status, 'success');
  assert.equal(result.jobId, 11);
  assert.throws(() => verifyBundle({ ...pair, jobName: 'No such job' }), CaptureError);
  assert.deepEqual(parseRunUrl(`https://github.com/microsoft/vscode/actions/runs/${RUN}`), TARGET);
  for (const bad of [
    `https://github.com/microsoft/vscode/actions/runs/${RUN}/attempts/1`,
    `https://github.com/microsoft/vscode/actions/runs/${RUN}\n`,
    ` https://github.com/microsoft/vscode/actions/runs/${RUN}`,
    `https://www.github.com/microsoft/vscode/actions/runs/${RUN}`,
  ]) {
    assert.throws(() => parseRunUrl(bad), CaptureError, bad);
  }
});

test('run audit file needs no chosen job but only follows the same valid envelope', async () => {
  const noCandidate = await fetchPair(TARGET, 1, 2, { fetch: makeFetch(routesFor({ later: [job(11, NAME, 2, 'failure')] })) });
  assert.deepEqual(findCandidates(noCandidate), []);
  const text = serializeRunAudit(noCandidate);
  assert.ok(text.endsWith('\n'));
  const saved = JSON.parse(text);
  assert.deepEqual(Object.keys(saved), ['prior', 'later', 'priorJobs', 'laterJobs']);
  const audit = auditAttempt(saved);
  assert.equal(audit.ok, true);
  assert.equal(audit.counts.executed, 1);

  const fresh = () => structuredClone(noCandidate);
  const bad = [];
  const crossRun = fresh(); crossRun.later.id += 1; bad.push(crossRun);
  const foreign = fresh(); foreign.laterJobs[0].jobs[0].run_id += 1; bad.push(foreign);
  const missing = fresh(); missing.laterJobs = []; bad.push(missing);
  const incomplete = fresh(); incomplete.laterJobs[0].total_count += 1; bad.push(incomplete);
  const running = fresh(); running.later.status = 'in_progress'; bad.push(running);
  const reversed = fresh(); reversed.later.run_attempt = 1; bad.push(reversed);
  for (const pair of bad) assert.throws(() => serializeRunAudit(pair), CaptureError);
  assert.throws(() => serializeRunAudit(undefined), CaptureError);
});

test('build-importer stages byte-identical copies and detects drift', () => {
  const dir = mkdtempSync(join(tmpdir(), 'importer-core-'));
  try {
    const digests = buildImporter({ targetDir: dir });
    assert.deepEqual(digests.map((d) => d.name), [...STAGED_FILES]);
    for (const { name, sha256 } of digests) {
      const source = readFileSync(join(SOURCE_DIR, name));
      assert.equal(createHash('sha256').update(readFileSync(join(dir, name))).digest('hex'), sha256);
      assert.equal(createHash('sha256').update(source).digest('hex'), sha256);
    }
    assert.doesNotThrow(() => buildImporter({ check: true, targetDir: dir }));
    const empty = mkdtempSync(join(tmpdir(), 'importer-empty-'));
    try {
      assert.throws(() => buildImporter({ check: true, targetDir: empty }), /missing/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
