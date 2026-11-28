// Browser-safe core of the public GitHub Actions run capture. No node: imports,
// no Buffer, no process. Shared by tools/capture-public-run.mjs (CLI) and the
// local importer page. Only unauthenticated GET requests to fixed
// api.github.com paths are made, through a fetch function the host supplies.
// The output is a local bundle for the offline validator; it is not
// authentication and not merge approval.

import { verifyGitHubAttempt, prepareAttemptEnvelope } from './verify-github-attempt.mjs';

/**
 * @typedef {{ owner: string, repo: string, runId: number }} RunTarget
 * @typedef {Record<string, unknown>} Projected A record reduced to validator-required fields.
 * @typedef {{ total_count: number, jobs: Projected[] }} JobsPage
 * @typedef {{ prior: Projected, later: Projected, priorJobs: JobsPage[], laterJobs: JobsPage[] }} AttemptPair
 * @typedef {AttemptPair & { jobName: string }} Bundle
 * @typedef {{ name: string, priorJobId: unknown, laterJobId: unknown }} Candidate
 * @typedef {{ name: string, priorCount: number, laterCount: number }} ExcludedJob
 * @typedef {(url: string, init: RequestInit) => Promise<Response>} FetchLike
 * @typedef {object} CaptureOptions
 * @property {FetchLike} [fetch] Defaults to globalThis.fetch.
 * @property {Record<string, string>} [headers] Request headers. Defaults to accept only.
 * @property {string} [rateLimitAdvice] Text appended to the rate limit message.
 * @property {string} [networkAdvice] Next-step text for a failed request.
 */

export const LIMITS = Object.freeze({
  maxBytes: 2 * 1024 * 1024, // per response
  maxPages: 10, // per attempt, 100 jobs per page
  requestMs: 10_000,
  totalMs: 45_000,
  perPage: 100,
  maxCandidates: 10,
});

// Crew's input limit, applied to the exact final UTF-8 bytes written out,
// including the trailing newline.
export const MAX_OUTPUT_BYTES = 1048576;

// `(?![\s\S])` asserts the true end of input, so a trailing newline never matches.
const URL_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/actions\/runs\/([1-9][0-9]{0,15})(?![\s\S])/;
const INT_RE = /^[1-9][0-9]{0,15}$/;
export const USAGE =
  'Usage: node tools/capture-public-run.mjs https://github.com/OWNER/REPO/actions/runs/ID --prior N --later N [--job "EXACT NAME"]';

const DEFAULT_RATE_ADVICE =
  ' This tool never uses a token. Alternatively export the attempt data locally with your own gh access and import that bundle.';
const DEFAULT_NETWORK_ADVICE = 'Check your network and try again.';

export class CaptureError extends Error {
  /**
   * @param {string} message
   * @param {string} [hint]
   * @param {number} [code]
   */
  constructor(message, hint, code = 1) {
    super(message);
    this.hint = hint;
    this.code = code;
  }
}

/**
 * @param {unknown} text
 * @param {string} label
 * @returns {number}
 */
export function safeInt(text, label) {
  if (typeof text !== 'string' || !INT_RE.test(text)) throw new CaptureError(`${label} must be a positive integer.`, USAGE);
  const n = Number(text);
  if (!Number.isSafeInteger(n)) throw new CaptureError(`${label} is too large.`, USAGE);
  return n;
}

/**
 * @param {unknown} raw
 * @returns {RunTarget}
 */
export function parseRunUrl(raw) {
  const m = typeof raw === 'string' ? URL_RE.exec(raw) : null;
  if (!m || m[2] === '.' || m[2] === '..') {
    throw new CaptureError(
      'Run URL must be exactly https://github.com/OWNER/REPO/actions/runs/ID (no credentials, port, query or fragment).',
      USAGE,
    );
  }
  return { owner: m[1], repo: m[2], runId: safeInt(m[3], 'run id') };
}

/**
 * @param {Response} response
 * @param {number} deadline
 * @returns {Promise<unknown>}
 */
async function readBounded(response, deadline) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > LIMITS.maxBytes) {
    await response.body?.cancel?.().catch(() => {});
    throw new CaptureError('GitHub response exceeds the size limit.', 'Nothing was captured.');
  }
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  /** @param {Uint8Array} chunk */
  const take = (chunk) => {
    size += chunk.byteLength;
    if (size > LIMITS.maxBytes) throw new CaptureError('GitHub response exceeds the size limit.', 'Nothing was captured.');
    chunks.push(chunk);
  };
  try {
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      try {
        for (;;) {
          if (Date.now() > deadline) throw new CaptureError('Capture timed out.', 'Try again later.');
          const { done, value } = await reader.read();
          if (done) break;
          take(value);
        }
      } finally {
        reader.cancel().catch(() => {});
      }
    } else {
      take(new Uint8Array(await response.arrayBuffer()));
    }
  } catch (e) {
    if (e instanceof CaptureError) throw e;
    throw new CaptureError('Could not read the GitHub response.', 'Check your network and try again.');
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    all.set(c, offset);
    offset += c.byteLength;
  }
  try {
    // ignoreBOM keeps a leading BOM in the text, so JSON.parse rejects it.
    return JSON.parse(new TextDecoder('utf-8', { ignoreBOM: true }).decode(all));
  } catch {
    throw new CaptureError('GitHub returned a response that is not JSON.', 'Nothing was captured.');
  }
}

/**
 * @param {Response} response
 * @param {string} advice
 * @returns {string}
 */
function rateLimitHint(response, advice) {
  /** @param {string} n */
  const h = (n) => response.headers?.get?.(n);
  const reset = Number(h('x-ratelimit-reset'));
  const retry = Number(h('retry-after'));
  let when = '';
  if (Number.isFinite(retry) && retry > 0 && h('retry-after')) when = ` Retry after about ${Math.min(retry, 86400)} seconds.`;
  else if (Number.isFinite(reset) && reset > 0 && h('x-ratelimit-reset')) {
    const date = new Date(reset * 1000);
    if (!Number.isNaN(date.getTime())) when = ` Limit resets at ${date.toISOString()}.`;
  }
  return `Wait and retry.${when}${advice}`;
}

/**
 * @param {CaptureOptions} opts
 * @param {string} path
 * @param {number} deadline
 * @returns {Promise<unknown>}
 */
async function getJson(opts, path, deadline) {
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const url = `https://api.github.com${path}`;
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new CaptureError('Capture timed out.', 'Try again later.');
  /** @type {Response} */
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: { ...(opts.headers ?? { accept: 'application/vnd.github+json' }) },
      signal: AbortSignal.timeout(Math.min(LIMITS.requestMs, remaining)),
    });
  } catch {
    throw new CaptureError('Request to GitHub failed, timed out or was redirected.', opts.networkAdvice ?? DEFAULT_NETWORK_ADVICE);
  }
  if (!response || response.redirected || (response.status >= 300 && response.status < 400)) {
    throw new CaptureError('GitHub redirected the request; redirects are not followed.', 'Check the owner, repository and run id.');
  }
  if (response.status === 429 || response.status === 403) {
    const limited = response.status === 429 || response.headers?.get?.('x-ratelimit-remaining') === '0' || response.headers?.get?.('retry-after');
    await response.body?.cancel?.().catch(() => {});
    if (limited) {
      throw new CaptureError(`GitHub rate limit reached (HTTP ${response.status}).`, rateLimitHint(response, opts.rateLimitAdvice ?? DEFAULT_RATE_ADVICE));
    }
    throw new CaptureError('GitHub refused the request (HTTP 403).', 'The run may not be public. This tool only reads public data.');
  }
  if (response.status === 404) {
    await response.body?.cancel?.().catch(() => {});
    throw new CaptureError('GitHub returned 404.', 'Check the URL and attempt numbers; the run or attempt may not exist or may not be public.');
  }
  if (response.status !== 200) {
    await response.body?.cancel?.().catch(() => {});
    throw new CaptureError(`GitHub returned HTTP ${response.status}.`, 'Try again later.');
  }
  return readBounded(response, deadline);
}

/**
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v */
const prim = (v) => (typeof v === 'string' ? (v.length <= 300 ? v : undefined) : typeof v === 'number' || v === null ? v : undefined);

/**
 * @param {unknown} run
 * @returns {Projected}
 */
function projectRun(run) {
  if (!isObj(run)) throw new CaptureError('Attempt metadata is malformed.', 'Nothing was captured.');
  return {
    id: prim(run.id),
    workflow_id: prim(run.workflow_id),
    run_attempt: prim(run.run_attempt),
    head_sha: prim(run.head_sha),
    repository: { id: isObj(run.repository) ? prim(run.repository.id) : undefined },
    status: prim(run.status),
    run_started_at: prim(run.run_started_at),
  };
}

/**
 * @param {unknown} job
 * @returns {Projected}
 */
function projectJob(job) {
  if (!isObj(job)) throw new CaptureError('A job entry is malformed.', 'Nothing was captured.');
  return {
    id: prim(job.id),
    run_id: prim(job.run_id),
    run_attempt: prim(job.run_attempt),
    head_sha: prim(job.head_sha),
    name: prim(job.name),
    status: prim(job.status),
    conclusion: prim(job.conclusion),
    started_at: prim(job.started_at),
    completed_at: prim(job.completed_at),
  };
}

/**
 * Reads the canonical run (its latest attempt) and checks it is the requested run.
 * @param {RunTarget} target
 * @param {CaptureOptions} opts
 * @param {number} [deadline]
 * @returns {Promise<Projected>}
 */
export async function fetchCanonicalRun(target, opts = {}, deadline = Date.now() + LIMITS.totalMs) {
  const run = projectRun(await getJson(opts, `/repos/${target.owner}/${target.repo}/actions/runs/${target.runId}`, deadline));
  if (run.id !== target.runId) throw new CaptureError('Run metadata is for a different run.', 'Nothing was captured.');
  const repo = /** @type {Projected} */ (run.repository);
  if (!Number.isSafeInteger(repo.id) || /** @type {number} */ (repo.id) <= 0) {
    throw new CaptureError('Run metadata has no valid repository.', 'Nothing was captured.');
  }
  if (!Number.isSafeInteger(run.run_attempt) || /** @type {number} */ (run.run_attempt) <= 0) {
    throw new CaptureError('Run metadata has no valid attempt number.', 'Nothing was captured.');
  }
  return run;
}

/**
 * @param {RunTarget} target
 * @param {number} attempt
 * @param {CaptureOptions} opts
 * @param {number} deadline
 * @returns {Promise<{ run: Projected, pages: JobsPage[] }>}
 */
export async function fetchAttempt(target, attempt, opts, deadline) {
  const base = `/repos/${target.owner}/${target.repo}/actions/runs/${target.runId}/attempts/${attempt}`;
  const label = `attempt ${attempt}`;
  const run = projectRun(await getJson(opts, base, deadline));
  if (run.id !== target.runId) throw new CaptureError(`${label} metadata is for a different run.`, 'Nothing was captured.');
  if (run.run_attempt !== attempt) throw new CaptureError(`${label} metadata reports a different attempt.`, 'Nothing was captured.');

  /** @type {JobsPage[]} */
  const pages = [];
  const ids = new Set();
  /** @type {number | null} */
  let total = null;
  let count = 0;
  for (let page = 1; ; page++) {
    if (page > LIMITS.maxPages) throw new CaptureError(`${label} has more jobs than the ${LIMITS.maxPages * LIMITS.perPage} job limit.`, 'Nothing was captured.');
    const body = await getJson(opts, `${base}/jobs?per_page=${LIMITS.perPage}&page=${page}`, deadline);
    if (!isObj(body) || !Array.isArray(body.jobs) || body.jobs.length > LIMITS.perPage) {
      throw new CaptureError(`${label} jobs page ${page} is malformed.`, 'Nothing was captured.');
    }
    const tc = body.total_count;
    if (typeof tc !== 'number' || !Number.isSafeInteger(tc) || tc < 0 || tc > LIMITS.maxPages * LIMITS.perPage) {
      throw new CaptureError(`${label} jobs total_count is invalid or over the limit.`, 'Nothing was captured.');
    }
    if (total === null) total = tc;
    else if (tc !== total) throw new CaptureError(`${label} jobs total_count changed between pages.`, 'Retry; the run may still be changing.');
    const jobs = body.jobs.map(projectJob);
    for (const j of jobs) {
      if (typeof j.id !== 'number' || !Number.isSafeInteger(j.id) || j.id <= 0) {
        throw new CaptureError(`${label} has a job with an invalid id.`, 'Nothing was captured.');
      }
      if (ids.has(j.id)) throw new CaptureError(`${label} contains duplicate job id ${j.id}.`, 'Nothing was captured.');
      ids.add(j.id);
      if (j.run_id !== run.id) throw new CaptureError(`${label} has a job from a different run.`, 'Nothing was captured.');
      if (j.run_attempt !== attempt) throw new CaptureError(`${label} has a job from a different attempt.`, 'Nothing was captured.');
    }
    pages.push({ total_count: total, jobs });
    count += jobs.length;
    if (count > total) throw new CaptureError(`${label} returned more jobs than total_count.`, 'Nothing was captured.');
    if (count === total) break;
    if (jobs.length < LIMITS.perPage) throw new CaptureError(`${label} jobs are incomplete.`, 'Nothing was captured.');
  }
  return { run, pages };
}

/**
 * Reads two attempts, one request at a time.
 * @param {RunTarget} target
 * @param {number} prior
 * @param {number} later
 * @param {CaptureOptions} opts
 * @param {number} [deadline]
 * @returns {Promise<AttemptPair>}
 */
export async function fetchPair(target, prior, later, opts = {}, deadline = Date.now() + LIMITS.totalMs) {
  const p = await fetchAttempt(target, prior, opts, deadline);
  const l = await fetchAttempt(target, later, opts, deadline);
  return { prior: p.run, later: l.run, priorJobs: p.pages, laterJobs: l.pages };
}

/**
 * Reads the canonical run, then its latest attempt and the one before it.
 * Returns `pair: null` when the run has no rerun attempt.
 * @param {RunTarget} target
 * @param {CaptureOptions} opts
 * @returns {Promise<{ latest: number, pair: AttemptPair | null }>}
 */
export async function fetchSuggestion(target, opts = {}) {
  const deadline = Date.now() + LIMITS.totalMs;
  const run = await fetchCanonicalRun(target, opts, deadline);
  const latest = /** @type {number} */ (run.run_attempt);
  if (latest < 2) return { latest, pair: null };
  const pair = await fetchPair(target, latest - 1, latest, opts, deadline);
  const repoId = /** @type {Projected} */ (run.repository).id;
  for (const r of [pair.prior, pair.later]) {
    if (/** @type {Projected} */ (r.repository).id !== repoId) {
      throw new CaptureError('Attempt metadata is for a different repository.', 'Nothing was captured.');
    }
  }
  return { latest, pair };
}

/**
 * @param {Bundle} bundle
 * @returns {ReturnType<typeof verifyGitHubAttempt>}
 */
export function verifyBundle(bundle) {
  try {
    return verifyGitHubAttempt(bundle);
  } catch (e) {
    const message = e instanceof Error ? e.message : '';
    throw new CaptureError(`Validator rejected the capture: ${message.replace(/^verifyGitHubAttempt: /, '')}`, 'The evidence does not show a verified rerun.');
  }
}

/**
 * Run-level audit file: the same attempt pair with no chosen job, offered only after the shared
 * envelope validator accepts it. It makes no claim about any job and does not approve a merge.
 * @param {AttemptPair} pair
 * @returns {string}
 */
export function serializeRunAudit(pair) {
  try {
    // 2000 records per attempt is the inspector's audit limit; a larger file would be refused there.
    prepareAttemptEnvelope(pair, { maxJobs: 2000 });
  } catch (e) {
    const message = e instanceof Error ? e.message : '';
    throw new CaptureError(`Validator rejected the capture: ${message.replace(/^verifyGitHubAttempt: /, '')}`, 'No run audit file is offered.');
  }
  const { prior, later, priorJobs, laterJobs } = pair;
  return serializeBundle({ prior, later, priorJobs, laterJobs });
}

const UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?Z(?![\s\S])/;

/**
 * Milliseconds for a real UTC timestamp such as 2026-01-01T00:00:00Z, else NaN.
 * @param {unknown} value
 * @returns {number}
 */
function utcMs(value) {
  const m = typeof value === 'string' ? UTC_RE.exec(value) : null;
  if (!m || typeof value !== 'string') return NaN;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) return NaN;
  return Date.parse(value);
}

/**
 * A real observed failure in the prior attempt: completed, exact attempt, valid
 * chronological UTC timestamps, started no earlier than that attempt's run start.
 * A job carried forward from an earlier attempt fails these checks.
 * @param {Projected} job
 * @param {Projected} priorRun
 * @returns {boolean}
 */
function isObservedPriorFailure(job, priorRun) {
  if (job.status !== 'completed' || job.conclusion !== 'failure') return false;
  if (job.run_id !== priorRun.id || job.run_attempt !== priorRun.run_attempt) return false;
  const runStart = utcMs(priorRun.run_started_at);
  const start = utcMs(job.started_at);
  const end = utcMs(job.completed_at);
  if (Number.isNaN(runStart) || Number.isNaN(start) || Number.isNaN(end)) return false;
  return runStart <= start && start <= end;
}

/**
 * Failed-to-passed candidates, each accepted by the validator, plus observed
 * prior failures whose name is not unique in an attempt (the validator rejects
 * ambiguous names, so they cannot be chosen).
 * @param {AttemptPair} bundle
 * @returns {{ candidates: Candidate[], excluded: ExcludedJob[] }}
 */
export function analyzeCandidates(bundle) {
  /** @param {JobsPage[]} pages */
  const flat = (pages) => pages.flatMap((p) => p.jobs);
  const prior = flat(bundle.priorJobs);
  const later = flat(bundle.laterJobs);
  const names = [...new Set(prior.filter((j) => isObservedPriorFailure(j, bundle.prior)).map((j) => j.name))];
  /** @type {Candidate[]} */
  const candidates = [];
  /** @type {ExcludedJob[]} */
  const excluded = [];
  for (const name of names) {
    if (typeof name !== 'string' || name === '') continue;
    const priorCount = prior.filter((j) => j.name === name).length;
    const laterCount = later.filter((j) => j.name === name).length;
    if (priorCount !== 1 || laterCount !== 1) {
      if (priorCount > 1 || laterCount > 1) excluded.push({ name, priorCount, laterCount });
      continue;
    }
    try {
      const r = verifyGitHubAttempt({ ...bundle, jobName: name });
      if (r.status === 'success') candidates.push({ name, priorJobId: prior.find((j) => j.name === name)?.id, laterJobId: r.jobId });
    } catch {
      // not a verified rerun; skip
    }
  }
  /** @param {{ name: string }} a @param {{ name: string }} b */
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { candidates: candidates.sort(byName), excluded: excluded.sort(byName) };
}

/**
 * @param {AttemptPair} bundle
 * @returns {Candidate[]}
 */
export function findCandidates(bundle) {
  return analyzeCandidates(bundle).candidates;
}

/**
 * CLI semantics: fetch both attempts, select the job (or require exactly one
 * candidate), and run the validator.
 * @param {{ owner: string, repo: string, runId: number, prior: number, later: number, job?: string }} args
 * @param {CaptureOptions} [opts]
 * @returns {Promise<{ bundle: Bundle, result: ReturnType<typeof verifyGitHubAttempt>, note?: string }>}
 */
export async function captureRun(args, opts = {}) {
  if (typeof (opts.fetch ?? globalThis.fetch) !== 'function') throw new CaptureError('No fetch implementation available.', 'Use Node 24.');
  const target = { owner: args.owner, repo: args.repo, runId: args.runId };
  const pair = await fetchPair(target, args.prior, args.later, opts);

  let jobName = args.job;
  /** @type {string | undefined} */
  let note;
  if (jobName === undefined) {
    const candidates = findCandidates(pair);
    if (candidates.length === 0) {
      throw new CaptureError('No job is verified as failed in the prior attempt and passed in the later attempt.', 'Pass --job with an exact job name to inspect another outcome.');
    }
    if (candidates.length > 1) {
      const shown = candidates.slice(0, LIMITS.maxCandidates).map((c, i) => `  ${i + 1}. ${JSON.stringify(c.name)}`);
      throw new CaptureError(
        `${candidates.length} jobs are verified failed-to-pass. Candidates, ranked by name:\n${shown.join('\n')}`,
        'Choose one and re-run with --job "EXACT NAME". Nothing was printed to stdout.',
        2,
      );
    }
    jobName = candidates[0].name;
    note = `Selected the only verified failed-to-pass job: ${JSON.stringify(jobName)}`;
  }
  const bundle = { ...pair, jobName };
  const result = verifyBundle(bundle);
  return { bundle, result, note };
}

/**
 * @param {Bundle} bundle
 * @returns {string}
 */
export function serializeBundle(bundle) {
  const text = `${JSON.stringify(bundle)}\n`;
  if (new TextEncoder().encode(text).length > MAX_OUTPUT_BYTES) {
    throw new CaptureError(
      `The capture is larger than the ${MAX_OUTPUT_BYTES}-byte Crew input limit.`,
      'Nothing was printed to stdout. Capture a run with fewer or shorter job records.',
    );
  }
  return text;
}
