// Offline validator for GitHub Actions rerun lineage. Checks local API JSON
// metadata only. It makes no attestation claim and performs no I/O.

const SHA_RE = /^[0-9a-f]{40}$/;
const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const KNOWN_CONCLUSIONS = new Set([
  'success',
  'failure',
  'cancelled',
  'skipped',
  'neutral',
  'timed_out',
  'action_required',
  'stale',
  'startup_failure',
]);

function fail(message) {
  throw new Error(`verifyGitHubAttempt: ${message}`);
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isId(v) {
  return Number.isSafeInteger(v) && v > 0;
}

function parseTime(v, label) {
  if (typeof v !== 'string') fail(`${label} is missing or invalid`);
  const m = TIME_RE.exec(v);
  if (!m) fail(`${label} is not a valid UTC timestamp`);
  const ms = Date.parse(v);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) + 'Z' !== v) {
    fail(`${label} is not a valid UTC timestamp`);
  }
  return ms;
}

function checkRun(run, label) {
  if (!isObject(run)) fail(`${label} metadata is missing`);
  if (!isId(run.id)) fail(`${label}.id is invalid`);
  if (!isId(run.workflow_id)) fail(`${label}.workflow_id is invalid`);
  if (!isId(run.run_attempt)) fail(`${label}.run_attempt is invalid`);
  if (typeof run.head_sha !== 'string' || !SHA_RE.test(run.head_sha)) {
    fail(`${label}.head_sha is not a full lowercase Git SHA`);
  }
  if (!isObject(run.repository) || !isId(run.repository.id)) {
    fail(`${label}.repository.id is invalid`);
  }
  if (run.status !== 'completed') fail(`${label} is not completed`);
  return parseTime(run.run_started_at, `${label}.run_started_at`);
}

function flattenJobs(pages, run, label) {
  if (!Array.isArray(pages) || pages.length === 0 || pages.length > 100) fail(`${label} pages are missing`);
  const jobs = [];
  let total = null;
  for (const page of pages) {
    if (!isObject(page) || !Array.isArray(page.jobs) || page.jobs.length > 100) fail(`${label} page is malformed`);
    if (!Number.isSafeInteger(page.total_count) || page.total_count < 0 || page.total_count > 10000) {
      fail(`${label} total_count is invalid`);
    }
    if (total === null) total = page.total_count;
    else if (total !== page.total_count) fail(`${label} total_count differs between pages`);
    jobs.push(...page.jobs);
  }
  if (jobs.length !== total) fail(`${label} is incomplete or paginated beyond supplied pages`);
  const ids = new Set();
  for (const job of jobs) {
    if (!isObject(job)) fail(`${label} contains a malformed job`);
    if (!isId(job.id)) fail(`${label} job id is invalid`);
    if (ids.has(job.id)) fail(`${label} contains duplicate job id ${job.id}`);
    ids.add(job.id);
    if (job.run_id !== run.id) fail(`${label} job ${job.id} belongs to a different run`);
    if (job.head_sha !== run.head_sha) fail(`${label} job ${job.id} has a different head_sha`);
    if (typeof job.name !== 'string' || job.name === '') fail(`${label} job ${job.id} name is invalid`);
    if (typeof job.status !== 'string') fail(`${label} job ${job.id} status is invalid`);
  }
  return jobs;
}

export function verifyGitHubAttempt({ prior, later, priorJobs, laterJobs, jobName } = {}) {
  if (typeof jobName !== 'string' || jobName === '' || jobName.length > 256) fail('jobName is missing or invalid');

  const priorStart = checkRun(prior, 'prior');
  const laterStart = checkRun(later, 'later');

  if (prior.repository.id !== later.repository.id) fail('repository differs');
  if (prior.workflow_id !== later.workflow_id) fail('workflow differs');
  if (prior.id !== later.id) fail('run id differs');
  if (prior.head_sha !== later.head_sha) fail('head_sha differs');
  if (!(later.run_attempt > prior.run_attempt)) fail('later attempt is not strictly greater');
  if (laterStart < priorStart) fail('later attempt started before prior attempt');

  const oldJobs = flattenJobs(priorJobs, prior, 'priorJobs');
  const newJobs = flattenJobs(laterJobs, later, 'laterJobs');

  if (oldJobs.filter((j) => j.name === jobName).length > 1) fail('prior job name is ambiguous');
  const matches = newJobs.filter((j) => j.name === jobName);
  if (matches.length === 0) fail('no later job with the exact name');
  if (matches.length > 1) fail('later job name is ambiguous');
  const job = matches[0];

  if (oldJobs.some((j) => j.id === job.id)) fail('later job retains an original job id');
  if (job.run_attempt !== later.run_attempt) fail('target job does not report the exact later attempt');
  if (job.status !== 'completed') fail('later job is not completed');
  if (typeof job.conclusion !== 'string' || !KNOWN_CONCLUSIONS.has(job.conclusion)) {
    fail('later job conclusion is unknown');
  }
  if (job.conclusion !== 'success' && job.conclusion !== 'failure') {
    fail(`later job conclusion ${job.conclusion} is not a pass or fail execution`);
  }
  const start = parseTime(job.started_at, 'later job started_at');
  const end = parseTime(job.completed_at, 'later job completed_at');
  if (start < laterStart) fail('later job started before later attempt');
  if (end < start) fail('later job ended before it started');

  return {
    runId: later.id,
    attempt: later.run_attempt,
    jobId: job.id,
    status: job.conclusion,
  };
}
