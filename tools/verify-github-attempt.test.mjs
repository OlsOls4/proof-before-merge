import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyGitHubAttempt } from './verify-github-attempt.mjs';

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

test('public Node.js: a missing coverage-linux result is reported on attempt 2', async () => {
  const {readFile} = await import('node:fs/promises');
  const record = JSON.parse(await readFile(new URL('./fixtures/nodejs-coverage-attempt.json', import.meta.url), 'utf8'));
  assert.deepEqual(verifyGitHubAttempt(record), {runId:45976976556,attempt:2,jobId:140432199240,status:'success'});
  record.laterJobs[0].jobs[0].run_attempt=1;
  assert.throws(()=>verifyGitHubAttempt(record),/exact later attempt/);
});
