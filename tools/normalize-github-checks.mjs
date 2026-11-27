import { openSync, closeSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { validateReport, MAX_IDS, MAX_REPORT_BYTES } from '../ui/src/compare.mts';

const MAX_CHECK_BYTES = 16 * MAX_REPORT_BYTES;
const pass = new Set(['success']);
const failure = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);
const notVerified = new Set(['neutral', 'skipped', 'cancelled', 'stale']);
const state = new Set(['queued', 'in_progress', 'requested', 'waiting', 'pending']);
const record = value => typeof value === 'object' && value !== null && !Array.isArray(value);
function fields(value, keys) {
  return record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// One separately maintained inventory of expected checks for both runs.
// Raw check-run pages are observations ONLY, never the expected inventory.
export function normalizeGitHubChecks(plan, commit, suite, pages) {
  if (!fields(plan, ['schemaVersion','toolchain','checks']) || plan.schemaVersion !== 1 || !Array.isArray(plan.checks) ||
      !plan.checks.length || plan.checks.length > MAX_IDS) throw new Error('Invalid expected check plan');
  const bindings = new Map();
  const appIds = new Set();
  for (const spec of plan.checks) {
    if (!fields(spec, ['id','name','appId']) || typeof spec.name !== 'string' || !spec.name.trim() || spec.name.length > 256 ||
        !Number.isSafeInteger(spec.appId) || spec.appId <= 0) throw new Error('Invalid expected check binding');
    appIds.add(spec.appId);
    const key = JSON.stringify([spec.appId, spec.name]);
    if (bindings.has(key)) throw new Error('Two planned checks map to the same GitHub app and name');
    bindings.set(key, spec.id);
  }
  if (appIds.size !== 1) throw new Error('A single-suite import requires one GitHub App in the plan');
  const [appId] = appIds;
  if (!record(suite) || !Number.isSafeInteger(suite.id) || suite.id <= 0 ||
      suite.head_sha !== commit || !record(suite.app) || suite.app.id !== appId) {
    throw new Error('Check suite does not match the requested commit and planned GitHub App');
  }
  const report = validateReport({
    schemaVersion: 1, commit, toolchain: plan.toolchain, planned: plan.checks.map(check => check.id), results: [],
  });
  if (/^(unknown|unspecified|n\/a)$/i.test(report.toolchain)) throw new Error('Declare a known toolchain');
  const sorted = [...bindings.entries()].sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  const scope = createHash('sha256').update(JSON.stringify([report.toolchain, sorted])).digest('hex');
  report.toolchain = 'github-checks-v1/' + scope;
  if (!Array.isArray(pages) || !pages.length || pages.length > 100) throw new Error('Expected paginated GitHub check-run pages');
  const seen = new Set(), observed = new Map(), runs = new Set();
  const expectedCount = pages[0]?.total_count;
  if (!Number.isSafeInteger(expectedCount) || expectedCount < 0 || expectedCount > 10000) throw new Error('Invalid GitHub result count');
  for (const page of pages) {
    if (!record(page) || page.total_count !== expectedCount || !Array.isArray(page.check_runs) || page.check_runs.length > 100) {
      throw new Error('GitHub page is incomplete or listing changed during pagination');
    }
    for (const run of page.check_runs) {
      if (!record(run) || !Number.isSafeInteger(run.id) || run.id <= 0 || run.head_sha !== commit ||
          typeof run.name !== 'string' || !record(run.app) || run.app.id !== appId ||
          !record(run.check_suite) || run.check_suite.id !== suite.id) {
        throw new Error('Check result is malformed or belongs to a different revision, suite or app');
      }
      if (runs.has(run.id)) throw new Error('Duplicated GitHub run across pages');
      runs.add(run.id);
      const id = bindings.get(JSON.stringify([run.app.id, run.name]));
      if (id === undefined) continue;
      if (seen.has(id)) throw new Error('Multiple run records match planned check ' + id + '; choose an unambiguous check scope');
      seen.add(id);
      if (state.has(run.status) && run.conclusion === null) continue;
      if (run.status !== 'completed') throw new Error('Unknown GitHub check state for ' + id);
      const status = pass.has(run.conclusion) ? 'passed' : failure.has(run.conclusion) ? 'failed'
        : notVerified.has(run.conclusion) ? 'skipped' : null;
      if (status === null) throw new Error('Unknown GitHub check conclusion for ' + id);
      observed.set(id, status);
    }
  }
  if (runs.size !== expectedCount) throw new Error('GitHub response is incomplete; fetch every page from the same check suite');
  report.results = report.planned.flatMap(id => observed.has(id) ? [{ id, status: observed.get(id) }] : []);
  return validateReport(report);
}

function readJson(path, max) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(max + 1);
    let size = 0;
    while (size < buf.length) {
      const n = readSync(fd, buf, size, buf.length - size, null);
      if (!n) break;
      size += n;
    }
    if (size > max) throw new Error('Input exceeds size limit');
    const text = new TextDecoder('utf-8', {fatal: true}).decode(buf.subarray(0, size));
    try { return JSON.parse(text); } catch { throw new Error('Invalid JSON input'); }
  } finally { closeSync(fd); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [planPath, sha, suitePath, pagesPath, ...extra] = process.argv.slice(2);
    if (!planPath || !sha || !suitePath || !pagesPath || extra.length) throw new Error('Usage: node tools/normalize-github-checks.mjs plan.json FULL_COMMIT_SHA suite.json checks.json');
    console.log(JSON.stringify(normalizeGitHubChecks(readJson(planPath, MAX_REPORT_BYTES), sha, readJson(suitePath, MAX_REPORT_BYTES), readJson(pagesPath, MAX_CHECK_BYTES)), null, 2));
  } catch (error) {
    console.error(error.code ? 'Could not read local input file' : error.message);
    process.exitCode = 1;
  }
}