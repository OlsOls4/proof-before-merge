import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditAttempt, MAX_AUDIT_JOBS } from './audit-github-attempt.mjs';
import { verifyGitHubAttempt } from './verify-github-attempt.mjs';

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const exact = () => load('vscode-exact-rerun');
const CARRIED = 'Detect Changes';
const RERUN = 'Linux / Remote (integration)';

const jobsIn = (pages) => pages.flatMap((p) => p.jobs);
const find = (pages, name) => jobsIn(pages).find((j) => j.name === name);
const row = (audit, name) => audit.rows.find((r) => r.name === name);
const run = (bundle) => auditAttempt(bundle);
const withoutJob = (bundle) => {
  const { jobName, ...rest } = bundle;
  return rest;
};
const mustNotAudit = (bundle, pattern) => {
  const a = run(bundle);
  assert.equal(a.ok, false);
  assert.match(a.message, pattern);
  assert.equal(a.rows, undefined);
  assert.equal(a.counts, undefined);
};

test('real VS Code run 46116479043 attempt 2: 2 executed, 18 carried, 26 skipped', () => {
  const a = run(exact());
  assert.equal(a.ok, true);
  assert.equal(a.observed, 46);
  assert.deepEqual(a.counts, { executed: 2, carried: 18, skipped: 26, unknown: 0 });
  assert.equal(row(a, RERUN).cls, 'executed');
  assert.equal(row(a, RERUN).id, 140895510176);
  assert.equal(row(a, CARRIED).cls, 'carried');
});

test('the same audit is produced with no job name, a named job, or a bogus name', () => {
  const named = run(exact());
  assert.deepEqual(run(withoutJob(exact())), named);
  assert.deepEqual(run({ ...exact(), jobName: 'No such job' }), named);
  assert.deepEqual(run({ ...exact(), jobName: 7 }), named);
});

test('the audit also reports the prior attempt records, without claiming how they ran', () => {
  const a = run(exact());
  assert.equal(a.priorAttempt, 1);
  assert.equal(a.priorObserved, jobsIn(exact().priorJobs).length);
  const t = a.priorRecorded;
  assert.equal(t.success + t.failure + t.skipped + t.other, a.priorObserved);
  assert.ok(t.failure >= 1);
});

test('all later records skipped: the audit stands while the strict named check rejects', () => {
  const b = exact();
  for (const j of jobsIn(b.laterJobs)) { j.status = 'completed'; j.conclusion = 'skipped'; }
  const a = run(withoutJob(b));
  assert.equal(a.ok, true);
  assert.deepEqual(a.counts, { executed: 0, carried: 0, skipped: 46, unknown: 0 });
  assert.throws(() => verifyGitHubAttempt(b), /not a pass or fail execution/);
  assert.deepEqual(run(b), a);
});

test('every later name ambiguous: no record is executed or carried, strict named check rejects', () => {
  const b = exact();
  for (const j of jobsIn(b.laterJobs)) j.name = 'same name';
  const a = run(withoutJob(b));
  assert.equal(a.ok, true);
  // Explicit skips are still decided first; every other record is unknown.
  assert.deepEqual(a.counts, { executed: 0, carried: 0, skipped: 26, unknown: 20 });
  assert.ok(a.rows.filter((r) => r.cls === 'unknown').every((r) => /appears 46 times/.test(r.reason)));
  assert.throws(() => verifyGitHubAttempt({ ...b, jobName: 'same name' }), /later job name is ambiguous/);
});

test('stale job id: strict named check rejects, audit keeps the record as unknown', () => {
  const stale = load('vscode-stale-must-reject');
  assert.throws(() => verifyGitHubAttempt(stale), /retains an original job id/);
  const a = run(stale);
  assert.equal(a.ok, true);
  assert.deepEqual(a.counts, { executed: 1, carried: 18, skipped: 26, unknown: 1 });
  assert.equal(row(a, RERUN).cls, 'unknown');
  assert.match(row(a, RERUN).reason, /repeats a job ID/);
  assert.deepEqual(run(withoutJob(stale)), a);
});

test('envelope failures produce no audit at all', () => {
  const crossRun = exact();
  crossRun.later.id += 1;
  mustNotAudit(crossRun, /run id differs/);

  const otherSha = exact();
  otherSha.later.head_sha = 'a'.repeat(40);
  mustNotAudit(otherSha, /head_sha differs/);

  const otherWorkflow = exact();
  otherWorkflow.later.workflow_id += 1;
  mustNotAudit(otherWorkflow, /workflow differs/);

  const otherRepo = exact();
  otherRepo.later.repository = { id: otherRepo.later.repository.id + 1 };
  mustNotAudit(otherRepo, /repository differs/);

  const foreignJob = exact();
  jobsIn(foreignJob.laterJobs)[0].run_id += 1;
  mustNotAudit(foreignJob, /different run/);

  const foreignSha = exact();
  jobsIn(foreignSha.priorJobs)[0].head_sha = 'b'.repeat(40);
  mustNotAudit(foreignSha, /different head_sha/);

  const noPages = exact();
  delete noPages.laterJobs;
  mustNotAudit(noPages, /pages are missing/);

  const emptyPrior = exact();
  emptyPrior.priorJobs = [];
  mustNotAudit(emptyPrior, /pages are missing/);

  const incomplete = exact();
  incomplete.laterJobs[0].total_count += 1;
  mustNotAudit(incomplete, /incomplete/);

  const missingPage = exact();
  missingPage.priorJobs = [{ ...missingPage.priorJobs[0], total_count: missingPage.priorJobs[0].total_count + 100 }];
  mustNotAudit(missingPage, /incomplete/);

  const split = exact();
  split.laterJobs.push({ total_count: split.laterJobs[0].total_count + 1, jobs: [] });
  mustNotAudit(split, /total_count differs/);

  const unfinished = exact();
  unfinished.later.status = 'in_progress';
  mustNotAudit(unfinished, /not completed/);

  mustNotAudit(undefined, /bundle is missing/);
  mustNotAudit(null, /bundle is missing/);
  mustNotAudit([], /bundle is missing/);
});

test('attempt order and time limits are enforced for the run-level audit', () => {
  const same = exact();
  same.later.run_attempt = same.prior.run_attempt;
  mustNotAudit(same, /strictly greater/);

  const lower = exact();
  [lower.prior, lower.later] = [lower.later, lower.prior];
  mustNotAudit(lower, /strictly greater|before prior/);

  const earlier = exact();
  earlier.later.run_started_at = '2026-11-28T00:00:00Z';
  mustNotAudit(earlier, /started before prior attempt/);

  for (const bad of ['yesterday', '2026-02-30T00:00:00Z', undefined]) {
    const b = exact();
    if (bad === undefined) delete b.later.run_started_at;
    else b.later.run_started_at = bad;
    mustNotAudit(b, /run_started_at/);
  }
});

test('a record that started before the later attempt is never executed', () => {
  const b = exact();
  const job = find(b.laterJobs, RERUN);
  job.started_at = '2026-11-28T06:30:00Z';
  job.completed_at = '2026-11-28T06:31:00Z';
  const a = run(b);
  assert.equal(a.ok, true);
  assert.notEqual(row(a, RERUN).cls, 'executed');
  assert.equal(a.counts.executed, 1);
});

test('row order does not depend on page order', () => {
  const b = exact();
  const forward = run(b);
  b.laterJobs[0].jobs.reverse();
  assert.deepEqual(run(b), forward);
});

test('reversed times: recorded skips stay skipped, other records become unknown', () => {
  const b = exact();
  const skipped = jobsIn(b.laterJobs).find((j) => j.conclusion === 'skipped');
  assert.ok(Date.parse(skipped.completed_at) < Date.parse(skipped.started_at));
  const a1 = run(b);
  assert.equal(row(a1, skipped.name).cls, 'skipped');

  for (const pages of [b.priorJobs, b.laterJobs]) find(pages, CARRIED).completed_at = '2026-11-28T06:24:00Z';
  const a2 = run(b);
  assert.equal(row(a2, CARRIED).cls, 'unknown');
  assert.equal(a2.counts.carried, 17);
});

test('duplicate names in the later attempt are unknown, not guessed', () => {
  const b = exact();
  const copy = { ...find(b.laterJobs, CARRIED), id: 140895510999 };
  b.laterJobs[0].jobs.push(copy);
  b.laterJobs[0].total_count += 1;
  const a = run(b);
  assert.equal(a.ok, true);
  const dupes = a.rows.filter((r) => r.name === CARRIED);
  assert.equal(dupes.length, 2);
  assert.ok(dupes.every((r) => r.cls === 'unknown' && /appears 2 times/.test(r.reason)));
});

test('duplicate names in the prior attempt are unknown', () => {
  const b = exact();
  b.priorJobs[0].jobs.push({ ...find(b.priorJobs, CARRIED), id: 140891363999 });
  b.priorJobs[0].total_count += 1;
  const a = run(b);
  assert.equal(a.ok, true);
  assert.equal(row(a, CARRIED).cls, 'unknown');
  assert.match(row(a, CARRIED).reason, /appears 2 times in attempt 1/);
});

test('identity mismatch is unknown', () => {
  const b = exact();
  find(b.laterJobs, CARRIED).run_attempt = 1;
  const a = run(b);
  assert.equal(a.ok, true);
  assert.equal(row(a, CARRIED).cls, 'unknown');
  assert.match(row(a, CARRIED).reason, /does not report run/);
  assert.equal(a.counts.carried, 17);
});

test('missing or invalid timestamps are unknown', () => {
  for (const bad of [undefined, 'not-a-time', '2026-11-28 06:24:51', '2026-02-30T06:24:51Z']) {
    const b = exact();
    const job = find(b.laterJobs, CARRIED);
    if (bad === undefined) delete job.started_at;
    else job.started_at = bad;
    const a = run(b);
    assert.equal(a.ok, true);
    assert.equal(row(a, CARRIED).cls, 'unknown', String(bad));
  }
});

test('unknown or missing conclusion is unknown, never carried', () => {
  for (const conclusion of ['mystery', 'SUCCESS', null, undefined, 7]) {
    const b = exact();
    for (const pages of [b.priorJobs, b.laterJobs]) {
      const job = find(pages, CARRIED);
      if (conclusion === undefined) delete job.conclusion;
      else job.conclusion = conclusion;
    }
    const a = run(b);
    assert.equal(a.ok, true);
    assert.equal(row(a, CARRIED).cls, 'unknown', String(conclusion));
    assert.match(row(a, CARRIED).reason, /conclusion/);
  }
  // Only the previous record's conclusion is unknown.
  const b = exact();
  find(b.priorJobs, CARRIED).conclusion = 'mystery';
  find(b.laterJobs, CARRIED).conclusion = 'mystery';
  assert.equal(row(run(b), CARRIED).cls, 'unknown');
  const c = exact();
  find(c.priorJobs, CARRIED).conclusion = 'mystery';
  assert.equal(row(run(c), CARRIED).cls, 'unknown');
});

test('carried needs both spans to end by the later attempt start and the previous start to follow its attempt start', () => {
  const lateEnd = exact();
  for (const pages of [lateEnd.priorJobs, lateEnd.laterJobs]) find(pages, CARRIED).completed_at = '2026-11-28T06:50:00Z';
  assert.equal(row(run(lateEnd), CARRIED).cls, 'unknown');

  const early = exact();
  for (const pages of [early.priorJobs, early.laterJobs]) find(pages, CARRIED).started_at = '2026-11-28T06:24:00Z';
  const a = run(early);
  assert.equal(row(a, CARRIED).cls, 'unknown');
  assert.match(row(a, CARRIED).reason, /before attempt 1 began/);
});

test('repeated job IDs', () => {
  // A later record reusing a prior job ID is never carried or executed.
  const b = exact();
  find(b.laterJobs, CARRIED).id = find(b.priorJobs, CARRIED).id;
  const a = run(b);
  assert.equal(a.ok, true);
  assert.equal(row(a, CARRIED).cls, 'unknown');
  assert.match(row(a, CARRIED).reason, /repeats a job ID/);

  // The requested job reusing a prior ID is unknown in the audit and rejected by the strict named check.
  const rerun = exact();
  find(rerun.laterJobs, RERUN).id = find(rerun.priorJobs, RERUN).id;
  assert.throws(() => verifyGitHubAttempt(rerun), /retains an original job id/);
  const r = run(rerun);
  assert.equal(r.ok, true);
  assert.equal(row(r, RERUN).cls, 'unknown');

  // Repeats inside one attempt are rejected by the verifier's pagination checks.
  const dup = exact();
  const first = dup.laterJobs[0].jobs[0];
  dup.laterJobs[0].jobs[1].id = first.id;
  const d = run(dup);
  assert.equal(d.ok, false);
  assert.match(d.message, /duplicate job id/);
});

test('a job reusing a prior ID does not become executed when another job is the target', () => {
  const b = exact();
  const reused = find(b.priorJobs, 'Monaco Editor').id;
  const job = find(b.laterJobs, 'Monaco Editor');
  job.id = reused;
  job.started_at = '2026-11-28T06:43:00Z';
  job.completed_at = '2026-11-28T06:44:00Z';
  const a = run(b);
  assert.equal(a.ok, true);
  assert.equal(row(a, 'Monaco Editor').cls, 'unknown');
});

test('size limit applies before any per-record check', () => {
  const b = exact();
  const filler = Array.from({ length: MAX_AUDIT_JOBS + 1 }, (_, i) => ({ id: i + 1 }));
  const pages = [];
  for (let i = 0; i < filler.length; i += 100) pages.push({ total_count: filler.length, jobs: filler.slice(i, i + 100) });
  b.laterJobs = pages;
  mustNotAudit(b, /limited to 2000/);
});

test('one prepared envelope serves every record: results match the strict named check', () => {
  const b = exact();
  const a = run(b);
  // Every executed row is exactly a job the strict named check accepts, and nothing else is.
  for (const r of a.rows) {
    let accepted = false;
    try { accepted = verifyGitHubAttempt({ ...b, jobName: r.name }).jobId === r.id; } catch { accepted = false; }
    assert.equal(r.cls === 'executed', accepted, r.name);
  }
});
