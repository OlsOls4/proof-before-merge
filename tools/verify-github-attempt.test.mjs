import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyGitHubAttempt, prepareAttemptEnvelope, verifyPreparedJob } from './verify-github-attempt.mjs';

// Cases marked "synthetic" use invented values. The "actions/checkout" case
// uses compact public identity: workflow 14067245, SHA f548e57e..., runs
// 43699735765 and 45008024904, both attempt 1. The repository ID there is a
// synthetic stand-in.
const SHA = 'f548e57e544e1ff5a4c46bf1e1b8685f8e4a348a';
const REPO = 1000;

const run = (o = {}) => ({
  id: 43699735765,
  workflow_id: 14067245,
  run_attempt: 1,
  head_sha: SHA,
  repository: { id: REPO },
  status: 'completed',
  run_started_at: '2025-01-01T00:00:00Z',
  ...o,
});

const job = (o = {}) => ({
  id: 1,
  run_id: 43699735765,
  head_sha: SHA,
  name: 'build',
  run_attempt: 2,
  status: 'completed',
  conclusion: 'success',
  started_at: '2025-01-01T00:00:00Z',
  completed_at: '2025-01-01T00:01:00Z',
  ...o,
});

const page = (jobs, total = jobs.length) => ({ total_count: total, jobs });

const base = (o = {}) => ({
  prior: run(),
  later: run({ run_attempt: 2, run_started_at: '2025-01-01T01:00:00Z' }),
  priorJobs: [page([job({ id: 1, conclusion: 'failure' })])],
  laterJobs: [
    page([job({ id: 2, started_at: '2025-01-01T01:00:05Z', completed_at: '2025-01-01T01:01:00Z' })]),
  ],
  jobName: 'build',
  ...o,
});

const laterJob = (o) => job({ id: 2, started_at: '2025-01-01T01:00:05Z', completed_at: '2025-01-01T01:01:00Z', ...o });

test('synthetic: valid re-execution pass', () => {
  assert.deepEqual(verifyGitHubAttempt(base()), {
    runId: 43699735765,
    attempt: 2,
    jobId: 2,
    status: 'success',
  });
});

test('synthetic: valid re-execution fail', () => {
  const r = verifyGitHubAttempt(base({ laterJobs: [page([laterJob({ conclusion: 'failure' })])] }));
  assert.equal(r.status, 'failure');
});

test('synthetic: jobs across multiple pages accepted', () => {
  const r = verifyGitHubAttempt(
    base({ laterJobs: [page([laterJob({ id: 3, name: 'other' })], 2), page([laterJob()], 2)] }),
  );
  assert.equal(r.jobId, 2);
});

test('actions/checkout distinct runs, both attempt 1, are rejected', () => {
  assert.throws(
    () =>
      verifyGitHubAttempt(
        base({
          prior: run({ id: 43699735765 }),
          later: run({ id: 45008024904, run_attempt: 1, run_started_at: '2025-01-01T01:00:00Z' }),
          laterJobs: [page([laterJob({ run_id: 45008024904 })])],
        }),
      ),
    /run id differs/,
  );
});

test('actions/checkout distinct runs rejected even if run id check is the only difference', () => {
  assert.throws(
    () =>
      verifyGitHubAttempt(
        base({
          prior: run({ id: 43699735765 }),
          later: run({ id: 45008024904, run_attempt: 2, run_started_at: '2025-01-01T01:00:00Z' }),
        }),
      ),
    /run id differs/,
  );
});

const rejects = (name, o, re) =>
  test(`synthetic: rejects ${name}`, () => {
    assert.throws(() => verifyGitHubAttempt(o), re);
  });

rejects('missing prior', base({ prior: undefined }), /prior metadata/);
rejects('missing jobName', base({ jobName: '' }), /jobName/);
rejects('invalid workflow_id', base({ later: run({ run_attempt: 2, workflow_id: 'x' }) }), /workflow_id/);
rejects('missing repository', base({ prior: run({ repository: undefined }) }), /repository\.id/);
rejects('different repository', base({ later: run({ run_attempt: 2, repository: { id: 9 } }) }), /repository differs/);
rejects('different workflow', base({ later: run({ run_attempt: 2, workflow_id: 5 }) }), /workflow differs/);
rejects('uppercase sha', base({ prior: run({ head_sha: SHA.toUpperCase() }) }), /head_sha/);
rejects('short sha', base({ prior: run({ head_sha: 'abc' }) }), /head_sha/);
rejects('different sha', base({ later: run({ run_attempt: 2, head_sha: 'a'.repeat(40) }) }), /head_sha differs/);
rejects('equal attempt', base({ later: run({ run_attempt: 1 }) }), /strictly greater/);
rejects('lower attempt', base({ prior: run({ run_attempt: 3 }) }), /strictly greater/);
rejects('later not completed', base({ later: run({ run_attempt: 2, status: 'in_progress' }) }), /not completed/);
rejects('prior not completed', base({ prior: run({ status: 'queued' }) }), /not completed/);
rejects('invalid start time', base({ later: run({ run_attempt: 2, run_started_at: 'yesterday' }) }), /run_started_at/);
rejects('impossible date', base({ later: run({ run_attempt: 2, run_started_at: '2025-02-30T00:00:00Z' }) }), /run_started_at/);
rejects('later starts before prior', base({ later: run({ run_attempt: 2, run_started_at: '2024-12-31T00:00:00Z' }) }), /before prior/);
rejects('missing job pages', base({ laterJobs: undefined }), /pages are missing/);
rejects('malformed page', base({ laterJobs: [{ total_count: 1 }] }), /malformed/);
rejects('total_count mismatch (incomplete)', base({ laterJobs: [page([laterJob()], 2)] }), /incomplete/);
rejects(
  'duplicate job ids across pages',
  base({ laterJobs: [page([laterJob()], 2), page([laterJob()], 2)] }),
  /duplicate/,
);
rejects('foreign run job', base({ laterJobs: [page([laterJob({ run_id: 7 })])] }), /different run/);
rejects('foreign sha job', base({ laterJobs: [page([laterJob({ head_sha: 'b'.repeat(40) })])] }), /head_sha/);
rejects(
  'ambiguous exact-name jobs',
  base({ laterJobs: [page([laterJob(), laterJob({ id: 3 })])] }),
  /ambiguous/,
);
rejects('no exact-name job', base({ laterJobs: [page([laterJob({ name: 'Build' })])] }), /no later job/);
rejects('skipped job', base({ laterJobs: [page([laterJob({ conclusion: 'skipped' })])] }), /skipped/);
rejects(
  'running job',
  base({ laterJobs: [page([laterJob({ status: 'in_progress', conclusion: null, completed_at: null })])] }),
  /not completed/,
);
rejects('retained original job id', base({ laterJobs: [page([laterJob({ id: 1 })])] }), /retains/);
rejects(
  'retained id of another original job',
  base({
    priorJobs: [page([job({ id: 1 }), job({ id: 9, name: 'lint' })], 2)],
    laterJobs: [page([laterJob({ id: 9 })])],
  }),
  /retains/,
);
rejects(
  'job start before later attempt start',
  base({ laterJobs: [page([laterJob({ started_at: '2025-01-01T00:59:59Z' })])] }),
  /before later attempt/,
);
rejects(
  'job end before start',
  base({ laterJobs: [page([laterJob({ completed_at: '2025-01-01T01:00:00Z' })])] }),
  /ended before/,
);
rejects('unknown conclusion', base({ laterJobs: [page([laterJob({ conclusion: 'weird' })])] }), /unknown/);
rejects('invalid job time', base({ laterJobs: [page([laterJob({ started_at: 'nope' })])] }), /started_at/);

test('public VS Code: exact rerun is accepted and one mutated job id is rejected', async () => {
  const {readFile} = await import('node:fs/promises');
  const load = async (name) => JSON.parse(await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
  const exact = await load('vscode-exact-rerun');
  const stale = await load('vscode-stale-must-reject');
  const name = 'Linux / Remote (integration)';
  const find = (pages, attempt) => pages.flatMap((p) => p.jobs).find((j) => j.name === name && j.run_attempt === attempt);

  const failed = find(exact.priorJobs, 1);
  assert.equal(exact.jobName, name);
  assert.equal(failed.id, 140891462845);
  assert.equal(failed.conclusion, 'failure');
  assert.equal(exact.prior.run_attempt, 1);
  assert.equal(exact.later.run_attempt, 2);
  assert.deepEqual(verifyGitHubAttempt(exact), {runId: 46116479043, attempt: 2, jobId: 140895510176, status: 'success'});

  // The negative control differs from the recorded file in exactly one field.
  const mutated = structuredClone(exact);
  find(mutated.laterJobs, 2).id = failed.id;
  assert.deepEqual(stale, mutated);
  assert.equal(find(stale.laterJobs, 2).id, failed.id);
  assert.throws(() => verifyGitHubAttempt(stale), /later job retains an original job id/);
});

test('public VS Code: recorded Detect Changes is a green attempt 2 record that predates attempt 2 and is rejected', async () => {
  const {readFile} = await import('node:fs/promises');
  const exact = JSON.parse(await readFile(new URL('./fixtures/vscode-exact-rerun.json', import.meta.url), 'utf8'));
  const name = 'Detect Changes';
  const only = (pages) => {
    const m = pages.flatMap((p) => p.jobs).filter((j) => j.name === name);
    assert.equal(m.length, 1);
    return m[0];
  };
  const before = only(exact.priorJobs);
  const carried = only(exact.laterJobs);
  assert.equal(before.id, 140891363135);
  assert.equal(carried.id, 140895510363);
  assert.notEqual(carried.id, before.id);
  assert.equal(carried.run_attempt, 2);
  assert.equal(carried.conclusion, 'success');
  assert.equal(carried.started_at, '2026-11-28T06:24:51Z');
  assert.equal(carried.completed_at, '2026-11-28T06:25:12Z');
  assert.equal(exact.later.run_started_at, '2026-11-28T06:42:12Z');
  // Same untouched bundle arrays; only the selected name differs from the accepted positive case.
  const snapshot = structuredClone(exact);
  assert.throws(() => verifyGitHubAttempt({ ...exact, jobName: name }), /later job started before later attempt/);
  assert.deepEqual(verifyGitHubAttempt(exact), {runId: 46116479043, attempt: 2, jobId: 140895510176, status: 'success'});
  assert.deepEqual(exact, snapshot);
});

test('public Node.js: a missing coverage-linux result is reported on attempt 2', async () => {
  const {readFile} = await import('node:fs/promises');
  const record = JSON.parse(await readFile(new URL('./fixtures/nodejs-coverage-attempt.json', import.meta.url), 'utf8'));
  assert.deepEqual(verifyGitHubAttempt(record), {runId:45976976556,attempt:2,jobId:140432199240,status:'success'});
  record.laterJobs[0].jobs[0].run_attempt=1;
  assert.throws(()=>verifyGitHubAttempt(record),/exact later attempt/);
});

test('shared envelope: validated without a job name, then judged per name from the same indexes', () => {
  const { jobName, ...bundle } = base();
  const ctx = prepareAttemptEnvelope(bundle);
  assert.deepEqual(verifyPreparedJob(ctx, 'build'), verifyGitHubAttempt(base()));
  assert.throws(() => verifyPreparedJob(ctx, 'missing'), /no later job/);
  assert.throws(() => verifyPreparedJob(ctx, ''), /jobName/);
  assert.throws(() => verifyPreparedJob({ ...ctx }, 'build'), /prepared envelope/);
  assert.throws(() => verifyPreparedJob(undefined, 'build'), /prepared envelope/);
});

test('shared envelope: bounded, and the same rejections as the strict check without needing a name', () => {
  const { jobName, ...ok } = base();
  assert.throws(() => prepareAttemptEnvelope(undefined), /bundle is missing/);
  assert.throws(() => prepareAttemptEnvelope({ ...ok, laterJobs: [page([laterJob()], 2)] }), /incomplete/);
  assert.throws(() => prepareAttemptEnvelope({ ...ok, later: run({ run_attempt: 2, run_started_at: '2024-12-31T00:00:00Z' }) }), /before prior/);
  assert.throws(() => prepareAttemptEnvelope({ ...ok, laterJobs: [page([laterJob({ run_id: 7 })])] }), /different run/);
  assert.throws(() => prepareAttemptEnvelope(ok, { maxJobs: 0 }), /limited to 0/);
  assert.doesNotThrow(() => prepareAttemptEnvelope(ok, { maxJobs: 1 }));
  // A caller cannot raise the bound above the hard maximum.
  assert.throws(() => prepareAttemptEnvelope({ ...ok, laterJobs: [{ total_count: 10001, jobs: [] }] }), /total_count/);
  // A named job is never needed, and an ambiguous or rejected name does not change the envelope verdict.
  const dup = { ...ok, laterJobs: [page([laterJob(), laterJob({ id: 3 })])] };
  const ctx = prepareAttemptEnvelope(dup);
  assert.throws(() => verifyPreparedJob(ctx, 'build'), /ambiguous/);
  assert.throws(() => verifyGitHubAttempt({ ...dup, jobName: 'build' }), /ambiguous/);
});
