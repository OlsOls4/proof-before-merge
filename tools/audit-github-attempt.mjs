// Pure, offline classification of every later-attempt job record in a GitHub Actions attempt bundle.
// No I/O. The run-level envelope (same repository, workflow, run and commit; complete chronological
// attempts; complete pages; unique job identity) comes from the shared validator, and "executed" is
// decided only by that validator's per-job check against the same prepared envelope. No chosen job is
// needed: a named job in the bundle is ignored here and is judged separately by the caller.
// Nothing in this module is authenticated, and it never certifies a merge or completeness beyond the
// supplied exports.

import { prepareAttemptEnvelope, verifyPreparedJob } from "./verify-github-attempt.mjs";

export const AUDIT_CLASSES = ["executed", "carried", "skipped", "unknown"];
export const MAX_AUDIT_JOBS = 2000;

// Conclusion values GitHub documents. Mirrors the verifier's set; an unlisted value is never guessed at.
const KNOWN_CONCLUSIONS = new Set([
  "success", "failure", "cancelled", "skipped", "neutral", "timed_out", "action_required", "stale", "startup_failure",
]);
const UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function errMsg(e) {
  return e && e.message ? e.message : String(e);
}

export function utcMs(v) {
  if (typeof v !== "string" || !UTC_RE.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) + "Z" === v ? ms : null;
}

export function tryVerify(verify, input) {
  try {
    return { ok: true, result: verify(input) };
  } catch (e) {
    return { ok: false, message: errMsg(e) };
  }
}

function auditOne(job, c) {
  const { prior, later, laterStart, priorStart, priorIds, priorByName, laterByName, verifyJob } = c;
  // Exact attempt identity, using the verifier's semantics: same run, same commit, same later attempt.
  if (job.run_id !== later.id || job.head_sha !== later.head_sha || job.run_attempt !== later.run_attempt) {
    return ["unknown", "The record does not report run " + later.id + ", this commit and attempt " + later.run_attempt + "."];
  }
  // Explicit skips are decided before any timestamp validation; recorded skips can have inverted times.
  if (job.status === "completed" && job.conclusion === "skipped") return ["skipped", "The record states conclusion skipped."];
  const dupes = laterByName.get(job.name).length;
  if (dupes > 1) return ["unknown", "The name appears " + dupes + " times in attempt " + later.run_attempt + ", so the record cannot be matched."];
  if (typeof job.conclusion !== "string" || !KNOWN_CONCLUSIONS.has(job.conclusion)) {
    return ["unknown", "The record's conclusion is missing or not a known GitHub value."];
  }
  const start = utcMs(job.started_at);
  const end = utcMs(job.completed_at);

  // The verifier is the only judge of "executed". It runs only when every cheap necessary condition
  // holds, and it answers from the prepared indexes, so no record triggers a rescan.
  const couldExecute = job.status === "completed" && (job.conclusion === "success" || job.conclusion === "failure")
    && !priorIds.has(job.id) && start !== null && end !== null && end >= start && start >= laterStart;
  if (couldExecute) {
    const verdict = tryVerify(verifyJob, job.name);
    if (verdict.ok && verdict.result.jobId === job.id && verdict.result.runId === later.id && verdict.result.attempt === later.run_attempt) {
      return ["executed", "Accepted by the single-job check."];
    }
  }

  const previous = priorByName.get(job.name)?.length ?? 0;
  if (previous === 0) return ["unknown", "No record with this name in attempt " + prior.run_attempt + ", and the single-job check did not accept it."];
  if (previous > 1) return ["unknown", "The name appears " + previous + " times in attempt " + prior.run_attempt + ", so the record cannot be matched."];
  if (priorIds.has(job.id)) return ["unknown", "The record repeats a job ID from attempt " + prior.run_attempt + "."];
  const p = priorByName.get(job.name)[0];
  if (p.run_attempt !== prior.run_attempt) return ["unknown", "The previous record does not report attempt " + prior.run_attempt + "."];
  const pStart = utcMs(p.started_at);
  const pEnd = utcMs(p.completed_at);
  if (job.status !== "completed" || p.status !== "completed" || typeof p.conclusion !== "string" || !KNOWN_CONCLUSIONS.has(p.conclusion)
    || start === null || end === null || end < start || pStart === null || pEnd === null || pEnd < pStart) {
    return ["unknown", "This record or the previous one is incomplete, or its times or conclusion are missing or invalid."];
  }
  if (p.started_at !== job.started_at || p.completed_at !== job.completed_at || p.conclusion !== job.conclusion) {
    return ["unknown", "Times or conclusion differ from the attempt " + prior.run_attempt + " record, and the single-job check did not accept it."];
  }
  // Lineage bounds: the previous record cannot predate its own attempt, and both spans must be over
  // by the time the later attempt began.
  if (pStart < priorStart) return ["unknown", "The previous record started before attempt " + prior.run_attempt + " began."];
  if (pEnd > laterStart || end > laterStart) return ["unknown", "A span ends after attempt " + later.run_attempt + " began."];
  if (!(start < laterStart)) return ["unknown", "Matches the previous record but does not start before attempt " + later.run_attempt + " began."];
  return ["carried", "Same start, completion and conclusion as attempt " + prior.run_attempt + " job " + p.id + "."];
}

// What the earlier attempt recorded. No claim about how those jobs ran: only the supplied records.
function priorTally(jobs) {
  const t = { success: 0, failure: 0, skipped: 0, other: 0 };
  for (const j of jobs) {
    if (j.status === "completed" && (j.conclusion === "success" || j.conclusion === "failure" || j.conclusion === "skipped")) t[j.conclusion] += 1;
    else t.other += 1;
  }
  return t;
}

// Returns { ok: false, message } when the envelope is not accepted; no partial audit is ever returned.
// A job name in the bundle is deliberately ignored: this is a run-level audit.
export function auditAttempt(bundle) {
  let ctx;
  try {
    ctx = prepareAttemptEnvelope(bundle, { maxJobs: MAX_AUDIT_JOBS });
  } catch (e) {
    return { ok: false, message: errMsg(e).replace(/^verifyGitHubAttempt: /, "") };
  }
  const { prior, later } = ctx;
  const c = { ...ctx, verifyJob: (name) => verifyPreparedJob(ctx, name) };
  const counts = { executed: 0, carried: 0, skipped: 0, unknown: 0 };
  const rows = ctx.laterJobs.map((job) => {
    const [cls, reason] = auditOne(job, c);
    counts[cls] += 1;
    return { id: job.id, name: job.name, cls, conclusion: typeof job.conclusion === "string" ? job.conclusion : "none", reason };
  });
  // Order does not depend on page order: class, then name, then job ID.
  rows.sort((a, b) => AUDIT_CLASSES.indexOf(a.cls) - AUDIT_CLASSES.indexOf(b.cls)
    || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || a.id - b.id);
  return {
    ok: true,
    runId: later.id,
    priorAttempt: prior.run_attempt,
    attempt: later.run_attempt,
    priorObserved: ctx.priorJobs.length,
    priorRecorded: priorTally(ctx.priorJobs),
    observed: ctx.laterJobs.length,
    counts,
    rows,
  };
}
