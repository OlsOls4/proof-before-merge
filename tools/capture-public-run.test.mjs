import test from 'node:test';
import assert from 'node:assert/strict';
import { main, parseArgs, captureRun, LIMITS, MAX_OUTPUT_BYTES } from './capture-public-run.mjs';

const SHA = 'a'.repeat(40);
const RUN = 46116479043;
const URL_OK = `https://github.com/microsoft/vscode/actions/runs/${RUN}`;
const API = `https://api.github.com/repos/microsoft/vscode/actions/runs/${RUN}`;
const NAME = 'Linux / Remote (integration)';

const runMeta = (attempt, extra = {}) => ({
  id: RUN,
  workflow_id: 7,
  run_attempt: attempt,
  head_sha: SHA,
  repository: { id: 99, full_name: 'ignored/ignored' },
  status: 'completed',
  run_started_at: attempt === 1 ? '2026-01-01T00:00:00Z' : '2026-01-01T01:00:00Z',
  html_url: 'https://example.invalid/raw-metadata',
  actor: { login: 'someone' },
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
  started_at: attempt === 1 ? '2026-01-01T00:01:00Z' : '2026-01-01T01:01:00Z',
  completed_at: attempt === 1 ? '2026-01-01T00:02:00Z' : '2026-01-01T01:02:00Z',
  steps: [{ name: 'secret step' }],
  log_url: 'https://example.invalid/logs',
  ...extra,
});

function json(body, init = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status: init.status ?? 200,
    headers: init.headers ?? {},
  });
}

function makeFetch(routes) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options });
    const r = routes[url];
    if (r === undefined) return json({}, { status: 404 });
    return typeof r === 'function' ? r() : r;
  };
  fn.calls = calls;
  return fn;
}

function happyRoutes({ priorJobs, laterJobs } = {}) {
  const p = priorJobs ?? [job(1, NAME, 1, 'failure'), job(2, 'Linux / Unit', 1, 'success')];
  const l = laterJobs ?? [job(11, NAME, 2, 'success'), job(12, 'Linux / Unit', 2, 'success')];
  return {
    [`${API}/attempts/1`]: () => json(runMeta(1)),
    [`${API}/attempts/2`]: () => json(runMeta(2)),
    [`${API}/attempts/1/jobs?per_page=100&page=1`]: () => json({ total_count: p.length, jobs: p }),
    [`${API}/attempts/2/jobs?per_page=100&page=1`]: () => json({ total_count: l.length, jobs: l }),
  };
}

async function run(argv, fetch) {
  let stdout = '';
  let stderr = '';
  const code = await main(argv, { fetch, stdout: (s) => (stdout += s), stderr: (s) => (stderr += s) });
  return { code, stdout, stderr };
}

const ARGS = [URL_OK, '--prior', '1', '--later', '2'];

test('valid run with --job prints only the projected bundle on stdout', async () => {
  const f = makeFetch(happyRoutes());
  const r = await run([...ARGS, '--job', NAME], f);
  assert.equal(r.code, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.jobName, NAME);
  assert.equal(out.later.run_attempt, 2);
  assert.deepEqual(Object.keys(out.later).sort(), ['head_sha', 'id', 'repository', 'run_attempt', 'run_started_at', 'status', 'workflow_id']);
  assert.deepEqual(out.later.repository, { id: 99 });
  assert.ok(!('steps' in out.laterJobs[0].jobs[0]));
  assert.ok(!r.stdout.includes('example.invalid'));
  assert.ok(!r.stdout.includes('someone'));
  assert.match(r.stderr, /not proof of origin or merge approval/);
  for (const c of f.calls) {
    assert.equal(c.options.method, 'GET');
    assert.equal(c.options.redirect, 'error');
    assert.ok(c.url.startsWith('https://api.github.com/repos/microsoft/vscode/'));
    assert.ok(!Object.keys(c.options.headers).some((h) => /authorization|cookie/i.test(h)));
  }
});

test('without --job a single verified failed-to-pass job is auto-selected and named on stderr', async () => {
  const r = await run(ARGS, makeFetch(happyRoutes()));
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.stdout).jobName, NAME);
  assert.ok(r.stderr.includes(JSON.stringify(NAME)));
});

test('multiple failed-to-pass candidates are listed on stderr and nothing is printed', async () => {
  const f = makeFetch(
    happyRoutes({
      priorJobs: [job(1, 'B job', 1, 'failure'), job(2, 'A job', 1, 'failure')],
      laterJobs: [job(11, 'B job', 2, 'success'), job(12, 'A job', 2, 'success')],
    }),
  );
  const r = await run(ARGS, f);
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.indexOf('"A job"') < r.stderr.indexOf('"B job"'));
  assert.match(r.stderr, /--job/);
});

test('stale same-SHA job reusing the original job id is rejected', async () => {
  const f = makeFetch(
    happyRoutes({
      priorJobs: [job(1, NAME, 1, 'failure')],
      laterJobs: [job(1, NAME, 2, 'success')],
    }),
  );
  const r = await run([...ARGS, '--job', NAME], f);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /original job id/);
});

test('without --job a stale copied job is not a candidate', async () => {
  const f = makeFetch(
    happyRoutes({ priorJobs: [job(1, NAME, 1, 'failure')], laterJobs: [job(1, NAME, 2, 'success')] }),
  );
  const r = await run(ARGS, f);
  assert.equal(r.code, 1);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /No job is verified/);
});

test('job from a different attempt is rejected', async () => {
  const f = makeFetch(happyRoutes({ laterJobs: [job(11, NAME, 1, 'success')] }));
  const r = await run([...ARGS, '--job', NAME], f);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /different attempt/);
  assert.equal(r.stdout, '');
});

test('attempt metadata for a different run or attempt is rejected', async () => {
  const routes = happyRoutes();
  routes[`${API}/attempts/2`] = () => json(runMeta(3));
  const r = await run([...ARGS, '--job', NAME], makeFetch(routes));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /different attempt/);
  const routes2 = happyRoutes();
  routes2[`${API}/attempts/1`] = () => json(runMeta(1, { id: RUN + 1 }));
  const r2 = await run([...ARGS, '--job', NAME], makeFetch(routes2));
  assert.match(r2.stderr, /different run/);
});

test('pagination collects every page in order', async () => {
  const many = Array.from({ length: 120 }, (_, i) => job(1000 + i, `job ${i}`, 2, 'success'));
  many[119] = job(1119, NAME, 2, 'success');
  const routes = happyRoutes({ priorJobs: [job(1, NAME, 1, 'failure')] });
  routes[`${API}/attempts/2/jobs?per_page=100&page=1`] = () => json({ total_count: 120, jobs: many.slice(0, 100) });
  routes[`${API}/attempts/2/jobs?per_page=100&page=2`] = () => json({ total_count: 120, jobs: many.slice(100) });
  const f = makeFetch(routes);
  const r = await run(ARGS, f);
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.stdout).laterJobs.length, 2);
  assert.ok(f.calls.some((c) => c.url.endsWith('/attempts/2/jobs?per_page=100&page=2')));
});

test('inconsistent total_count, duplicate ids and incomplete pages fail closed', async () => {
  const first = Array.from({ length: 100 }, (_, i) => job(2000 + i, `j${i}`, 2, 'success'));
  const cases = {
    'total_count changed': [{ total_count: 101, jobs: first }, { total_count: 102, jobs: [job(3000, 'x', 2, 'success')] }],
    'duplicate job id': [{ total_count: 101, jobs: first }, { total_count: 101, jobs: [first[0]] }],
    incomplete: [{ total_count: 150, jobs: first }, { total_count: 150, jobs: [job(3000, 'x', 2, 'success')] }],
    'empty page': [{ total_count: 150, jobs: first }, { total_count: 150, jobs: [] }],
  };
  for (const [label, pages] of Object.entries(cases)) {
    const routes = happyRoutes();
    routes[`${API}/attempts/2/jobs?per_page=100&page=1`] = () => json(pages[0]);
    routes[`${API}/attempts/2/jobs?per_page=100&page=2`] = () => json(pages[1]);
    const r = await run([...ARGS, '--job', NAME], makeFetch(routes));
    assert.equal(r.code, 1, label);
    assert.equal(r.stdout, '', label);
  }
});

test('page count is bounded', async () => {
  const routes = happyRoutes();
  const page = (n) => Array.from({ length: 100 }, (_, i) => job(n * 1000 + i, `j${n}-${i}`, 2, 'success'));
  // total_count larger than the page limit is refused outright
  routes[`${API}/attempts/2/jobs?per_page=100&page=1`] = () => json({ total_count: LIMITS.maxPages * 100 + 1, jobs: page(1) });
  const r = await run([...ARGS, '--job', NAME], makeFetch(routes));
  assert.equal(r.code, 1);
  assert.match(r.stderr, /over the limit/);
});

test('ambiguous later job names are rejected', async () => {
  const f = makeFetch(
    happyRoutes({ laterJobs: [job(11, NAME, 2, 'success'), job(12, NAME, 2, 'success')] }),
  );
  const r = await run([...ARGS, '--job', NAME], f);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ambiguous/);
  const r2 = await run(ARGS, makeFetch(happyRoutes({ laterJobs: [job(11, NAME, 2, 'success'), job(12, NAME, 2, 'success')] })));
  assert.equal(r2.code, 1);
  assert.equal(r2.stdout, '');
});

test('invalid URLs and arguments are refused before any request', async () => {
  const bad = [
    'http://github.com/o/r/actions/runs/1',
    'https://user:pw@github.com/o/r/actions/runs/1',
    'https://github.com:443/o/r/actions/runs/1',
    'https://github.com/o/r/actions/runs/1?x=1',
    'https://github.com/o/r/actions/runs/1#frag',
    'https://github.com/o/r/actions/runs/1/',
    'https://github.com/o/r/actions/runs/0',
    'https://github.com/o/r/actions/runs/01',
    'https://github.com/o/r/actions/runs/99999999999999999999',
    'https://github.com/o/../actions/runs/1',
    'https://api.github.com/o/r/actions/runs/1',
    'https://github.com/o/r/actions/runs/1/job/2',
  ];
  for (const u of bad) {
    const f = makeFetch({});
    const r = await run([u, '--prior', '1', '--later', '2'], f);
    assert.equal(r.code, 1, u);
    assert.equal(r.stdout, '', u);
    assert.equal(f.calls.length, 0, u);
  }
  for (const a of [
    [URL_OK],
    [URL_OK, '--prior', '2', '--later', '2'],
    [URL_OK, '--prior', '3', '--later', '2'],
    [URL_OK, '--prior', '1.5', '--later', '2'],
    [URL_OK, '--prior', '1', '--later', '2', '--job', ''],
    [URL_OK, '--prior', '1', '--prior', '1', '--later', '2'],
    [URL_OK, '--prior', '1', '--later', '2', '--token', 'x'],
    [`${URL_OK}\n`, '--prior', '1', '--later', '2'],
  ]) {
    const f = makeFetch({});
    const r = await run(a, f);
    assert.equal(r.code, 1, a.join(' '));
    assert.equal(f.calls.length, 0);
  }
  assert.deepEqual(parseArgs([...ARGS, '--job', 'x']).job, 'x');
});

test('403 rate limit, 429 and plain 403 give distinct stderr guidance without bodies', async () => {
  const body = 'SECRET-BODY-TEXT';
  const mk = (status, headers) => {
    const routes = happyRoutes();
    routes[`${API}/attempts/1`] = () => json(body, { status, headers });
    return makeFetch(routes);
  };
  const a = await run(ARGS, mk(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' }));
  assert.equal(a.code, 1);
  assert.match(a.stderr, /rate limit/);
  assert.match(a.stderr, /resets at 2027-01-15T08:00:00\.000Z/);
  const b = await run(ARGS, mk(429, { 'retry-after': '60' }));
  assert.match(b.stderr, /rate limit/);
  assert.match(b.stderr, /60 seconds/);
  const c = await run(ARGS, mk(403, {}));
  assert.match(c.stderr, /refused/);
  for (const r of [a, b, c]) {
    assert.equal(r.stdout, '');
    assert.ok(!r.stderr.includes(body));
    assert.match(r.stderr, /Next:/);
  }
});

test('oversized payloads are refused by content-length and by streamed size', async () => {
  const huge = 'x'.repeat(LIMITS.maxBytes + 10);
  const declared = happyRoutes();
  declared[`${API}/attempts/1`] = () => json('{}', { headers: { 'content-length': String(LIMITS.maxBytes + 1) } });
  const r1 = await run(ARGS, makeFetch(declared));
  assert.equal(r1.code, 1);
  assert.match(r1.stderr, /size limit/);
  const streamed = happyRoutes();
  streamed[`${API}/attempts/1`] = () => json(JSON.stringify({ filler: huge }));
  const r2 = await run(ARGS, makeFetch(streamed));
  assert.equal(r2.code, 1);
  assert.match(r2.stderr, /size limit/);
  assert.equal(r2.stdout, '');
  assert.ok(!r2.stderr.includes('xxxx'));
});

test('redirects, network failures and non-JSON bodies fail closed', async () => {
  const redirect = happyRoutes();
  redirect[`${API}/attempts/1`] = () => new Response(null, { status: 301, headers: { location: 'https://evil.invalid/' } });
  const r1 = await run(ARGS, makeFetch(redirect));
  assert.match(r1.stderr, /redirect/);
  const boom = async () => {
    throw new Error('ECONNRESET secret');
  };
  const r2 = await run(ARGS, boom);
  assert.equal(r2.code, 1);
  assert.ok(!r2.stderr.includes('secret'));
  const bad = happyRoutes();
  bad[`${API}/attempts/1`] = () => json('<html>not json</html>');
  const r3 = await run(ARGS, makeFetch(bad));
  assert.match(r3.stderr, /not JSON/);
  assert.ok(!r3.stderr.includes('<html>'));
});

test('unknown flags are not echoed', async () => {
  const f = makeFetch({});
  const r = await run([URL_OK, '--prior', '1', '--later', '2', '--SECRET-flag-123', 'x'], f);
  assert.equal(r.code, 1);
  assert.equal(f.calls.length, 0);
  assert.match(r.stderr, /Unknown argument/);
  assert.ok(!r.stderr.includes('SECRET-flag-123'));
});

test('malformed rate-limit reset dates are not rendered as dates', async () => {
  for (const reset of ['99999999999999999', '1e30', 'abc']) {
    const routes = happyRoutes();
    routes[`${API}/attempts/1`] = () => json('x', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset } });
    const r = await run(ARGS, makeFetch(routes));
    assert.equal(r.code, 1, reset);
    assert.match(r.stderr, /rate limit/, reset);
    assert.ok(!/resets at/.test(r.stderr), reset);
    assert.equal(r.stdout, '', reset);
  }
});

test('auto-selection ignores failures that were not observed in the exact prior attempt', async () => {
  const later = (name, id) => job(id, name, 2, 'success');
  const bad = {
    'started before the prior run started': { started_at: '2025-12-31T23:00:00Z', completed_at: '2025-12-31T23:01:00Z' },
    'completed before started': { started_at: '2026-01-01T00:05:00Z', completed_at: '2026-01-01T00:04:00Z' },
    'malformed started_at': { started_at: 'yesterday' },
    'non-UTC offset': { started_at: '2026-01-01T00:01:00+00:00' },
    'impossible date': { started_at: '2026-02-31T00:01:00Z', completed_at: '2026-03-03T00:01:00Z' },
    'trailing newline': { started_at: '2026-01-01T00:01:00Z\n' },
    'missing completed_at': { completed_at: null },
    'not completed': { status: 'in_progress' },
  };
  for (const [label, extra] of Object.entries(bad)) {
    const r = await run(ARGS, makeFetch(happyRoutes({ priorJobs: [job(1, NAME, 1, 'failure', extra)], laterJobs: [later(NAME, 11)] })));
    assert.equal(r.code, 1, label);
    assert.equal(r.stdout, '', label);
  }
  const carried = { started_at: '2025-12-31T23:00:00Z', completed_at: '2025-12-31T23:01:00Z' };
  const only = await run(ARGS, makeFetch(happyRoutes({ priorJobs: [job(1, 'Carried', 1, 'failure', carried)], laterJobs: [later('Carried', 11)] })));
  assert.equal(only.code, 1);
  assert.equal(only.stdout, '');
  assert.match(only.stderr, /No job is verified/);

  // A carried-forward failure does not make a real prior failure ambiguous.
  const mixed = await run(
    ARGS,
    makeFetch(
      happyRoutes({
        priorJobs: [job(1, 'Carried', 1, 'failure', carried), job(2, NAME, 1, 'failure')],
        laterJobs: [later('Carried', 11), later(NAME, 12)],
      }),
    ),
  );
  assert.equal(mixed.code, 0);
  assert.equal(JSON.parse(mixed.stdout).jobName, NAME);

  // A failure that starts exactly when the prior run started is real.
  const edge = await run(
    ARGS,
    makeFetch(happyRoutes({ priorJobs: [job(1, NAME, 1, 'failure', { started_at: '2026-01-01T00:00:00Z' })], laterJobs: [later(NAME, 11)] })),
  );
  assert.equal(edge.code, 0);
});

// Build a run whose compact bundle is near the Crew input limit. Filler names
// use two-byte characters so the byte count differs from the string length.
function bigRoutes(fillers, pad = 0) {
  const name = (i) => `${'\u00e9'.repeat(245)}${String(i).padStart(5, '0')}${'p'.repeat(Math.min(50, Math.max(0, pad - 50 * i)))}`;
  const half = Math.floor(fillers / 2);
  const priorJobs = [job(1, NAME, 1, 'failure')];
  const laterJobs = [job(11, NAME, 2, 'success')];
  for (let i = 0; i < fillers; i++) {
    if (i < half) priorJobs.push(job(100000 + i, name(i), 1, 'success'));
    else laterJobs.push(job(200000 + i, name(i), 2, 'success'));
  }
  const routes = {
    [`${API}/attempts/1`]: () => json(runMeta(1)),
    [`${API}/attempts/2`]: () => json(runMeta(2)),
  };
  for (const [attempt, all] of [[1, priorJobs], [2, laterJobs]]) {
    for (let page = 1; (page - 1) * 100 < all.length; page++) {
      routes[`${API}/attempts/${attempt}/jobs?per_page=100&page=${page}`] = () =>
        json({ total_count: all.length, jobs: all.slice((page - 1) * 100, page * 100) });
    }
  }
  return routes;
}

async function outputBytes(fillers, pad = 0) {
  const args = parseArgs([...ARGS, '--job', NAME]);
  const { bundle } = await captureRun(args, { fetch: makeFetch(bigRoutes(fillers, pad)) });
  return Buffer.byteLength(`${JSON.stringify(bundle)}\n`, 'utf8');
}

test('output is capped at exactly 1048576 UTF-8 bytes including the newline, before any stdout or note', async () => {
  assert.equal(MAX_OUTPUT_BYTES, 1048576);
  let fillers = 1300;
  const s = await outputBytes(fillers);
  const per = s - (await outputBytes(fillers - 2)) ;
  fillers += Math.floor((MAX_OUTPUT_BYTES - s) / (per / 2));
  while ((await outputBytes(fillers + 1)) <= MAX_OUTPUT_BYTES) fillers++;
  while ((await outputBytes(fillers)) > MAX_OUTPUT_BYTES) fillers--;
  const gap = MAX_OUTPUT_BYTES - (await outputBytes(fillers));
  assert.ok(gap >= 0 && gap < 50 * fillers);

  // Exactly at the limit: accepted, auto-selected note present.
  const exact = await run(ARGS, makeFetch(bigRoutes(fillers, gap)));
  assert.equal(exact.code, 0);
  assert.equal(Buffer.byteLength(exact.stdout, 'utf8'), MAX_OUTPUT_BYTES);
  assert.ok(exact.stdout.endsWith('}\n'));
  assert.ok(!exact.stdout.slice(0, -1).includes('\n'));
  assert.match(exact.stderr, /Selected the only verified/);

  // One byte over: rejected, nothing on stdout, no success or selection note.
  const over = await run(ARGS, makeFetch(bigRoutes(fillers, gap + 1)));
  assert.equal(over.code, 1);
  assert.equal(over.stdout, '');
  assert.match(over.stderr, /1048576-byte/);
  assert.ok(!/Selected the only/.test(over.stderr));
  assert.ok(!/Validator accepted/.test(over.stderr));
});
