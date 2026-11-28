// Local importer page. Reads two attempts of one public GitHub Actions run from
// exactly https://api.github.com after an explicit click, shows verified
// failed-to-passed jobs, and offers one local bundle file for Crew's inspector.
// All data is written with textContent. Nothing is stored. Nothing is fetched
// on load, paste or edit.

import {
  CaptureError,
  LIMITS,
  analyzeCandidates,
  fetchPair,
  fetchSuggestion,
  parseRunUrl,
  safeInt,
  serializeBundle,
  serializeRunAudit,
  verifyBundle,
} from './core/capture-core.mjs';

/**
 * @typedef {import('./core/capture-core.mjs').RunTarget} RunTarget
 * @typedef {import('./core/capture-core.mjs').AttemptPair} AttemptPair
 * @typedef {import('./core/capture-core.mjs').Candidate} Candidate
 * @typedef {import('./core/capture-core.mjs').ExcludedJob} ExcludedJob
 * @typedef {{ latest: number, pair: AttemptPair | null, readAt: string, candidates: Candidate[], excluded: ExcludedJob[] }} Session
 * @typedef {{ text: string, filename: string }} Prepared
 */

const MAX_URL_LENGTH = 256;
const MAX_ATTEMPT_REQUESTS = 1 + LIMITS.maxPages; // one attempt: metadata plus job pages
const RATE_ADVICE = ' This page never uses a token. Use the command-line helper or a local bundle instead.';
const NETWORK_ADVICE =
  'The browser blocked the response or GitHub did not answer. The anonymous limit of 60 requests per hour per IP address may be used up. Try again later.';

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @param {new () => T} type
 * @returns {T}
 */
function byId(id, type) {
  const node = document.getElementById(id);
  if (!(node instanceof type)) throw new Error(`Missing element ${id}`);
  return node;
}

const urlInput = byId('run-url', HTMLInputElement);
const parsedText = byId('parsed', HTMLElement);
const readButton = byId('read', HTMLButtonElement);
const statusText = byId('status', HTMLElement);
const rateText = byId('rate', HTMLElement);
const resultBox = byId('result', HTMLElement);
const readAtText = byId('read-at', HTMLElement);
const priorInput = byId('prior', HTMLInputElement);
const laterInput = byId('later', HTMLInputElement);
const rereadButton = byId('reread', HTMLButtonElement);
const rereadNote = byId('reread-note', HTMLElement);
const candidatesBox = byId('candidates', HTMLElement);
const excludedList = byId('excluded', HTMLElement);
const prepareButton = byId('prepare', HTMLButtonElement);
const auditButton = byId('audit', HTMLButtonElement);
const saveBox = byId('save-box', HTMLElement);
const saveButton = byId('save', HTMLButtonElement);
const showTextButton = byId('show-text', HTMLButtonElement);
const fallbackText = byId('fallback', HTMLTextAreaElement);

/** @type {RunTarget | null} */
let target = null;
/** @type {Session | null} */
let session = null;
/** @type {Prepared | null} */
let prepared = null;
let busy = false;
/** @type {{ remaining: number | null, reset: number | null }} */
const rate = { remaining: null, reset: null };

/**
 * Display only. Control, format, bidi and lone surrogate characters become
 * visible escapes. Bundle values are never altered.
 * @param {unknown} value
 * @returns {string}
 */
function show(value) {
  const text = typeof value === 'string' ? value : String(value);
  return text.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, (ch) => `\\u{${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`);
}

/**
 * @param {Element} node
 * @param {string} text
 */
function setText(node, text) {
  node.textContent = text;
}

/** @param {string} text */
function say(text) {
  setText(statusText, text);
}

/**
 * Explains why pasted text is not accepted. The core regex stays the only
 * source of owner, repository and run id.
 * @param {string} text
 * @returns {string}
 */
function explainUrl(text) {
  if (!text.startsWith('https://github.com/')) return 'Only https://github.com run URLs are supported.';
  if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:pull|commit|actions\/workflows|blob|tree)\//.test(text)) {
    return 'Open the run from the Actions tab and paste that URL.';
  }
  if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/[0-9]+[/?#]/.test(text)) return 'Remove everything after the run number.';
  return 'Use exactly https://github.com/OWNER/REPO/actions/runs/ID (no credentials, port, query or fragment).';
}

/** @param {number} need */
function rateBlocked(need) {
  return rate.remaining !== null && rate.reset !== null && rate.remaining < need && rate.reset * 1000 > Date.now();
}

function renderRate() {
  if (rate.remaining === null) {
    setText(rateText, 'GitHub rate limit: unknown until the first read.');
    return;
  }
  const resetDate = rate.reset === null ? null : new Date(rate.reset * 1000);
  const reset = resetDate !== null && Number.isFinite(resetDate.getTime()) ? resetDate.toISOString() : 'unknown';
  setText(rateText, `GitHub rate limit: ${rate.remaining} requests left, resets at ${reset}.`);
}

/** @returns {{ prior: number, later: number } | null} */
function readPairInputs() {
  if (!session) return null;
  try {
    const prior = safeInt(priorInput.value, 'Prior');
    const later = safeInt(laterInput.value, 'Later');
    if (later <= prior || later > session.latest) return null;
    return { prior, later };
  } catch {
    return null;
  }
}

function render() {
  const fetchNeed = 2 * 2;
  readButton.disabled = busy || target === null || rateBlocked(5);
  const pair = readPairInputs();
  const current = session?.pair;
  const changed = pair !== null && !(current && current.prior.run_attempt === pair.prior && current.later.run_attempt === pair.later);
  rereadButton.disabled = busy || !changed || target === null || rateBlocked(fetchNeed);
  setText(
    rereadNote,
    `Reading attempts again sends ${fetchNeed} to ${2 * MAX_ATTEMPT_REQUESTS} requests to https://api.github.com, typically ${fetchNeed}.`,
  );
  const selected = candidatesBox.querySelector('input[type="radio"]:checked');
  prepareButton.disabled = busy || !current || !(selected instanceof HTMLInputElement);
  auditButton.disabled = busy || !current;
  saveBox.hidden = prepared === null;
  resultBox.hidden = session === null || session.latest < 2;
  // Inputs are locked during a read so a result can never land after an edit.
  urlInput.disabled = busy;
  priorInput.disabled = busy;
  laterInput.disabled = busy;
  renderRate();
}

function clearPrepared() {
  prepared = null;
  fallbackText.value = '';
  fallbackText.hidden = true;
}

function clearCandidates() {
  candidatesBox.replaceChildren();
  excludedList.replaceChildren();
  excludedList.hidden = true;
}

function clearSession() {
  session = null;
  clearPrepared();
  clearCandidates();
  say('');
}

function onUrlInput() {
  clearSession();
  const text = urlInput.value.trim();
  target = null;
  if (text === '') {
    setText(parsedText, 'Paste a public run URL. Nothing is sent until you click.');
  } else if (text.length > MAX_URL_LENGTH) {
    setText(parsedText, 'The URL is too long.');
  } else {
    try {
      target = parseRunUrl(text);
      setText(
        parsedText,
        `${show(target.owner)}/${show(target.repo)}, run ${target.runId}. Reading sends up to ${1 + 2 * MAX_ATTEMPT_REQUESTS} requests to https://api.github.com, typically 5. Anonymous limit: 60 per hour per IP address.`,
      );
    } catch {
      setText(parsedText, explainUrl(text));
    }
  }
  render();
}

/**
 * Wraps fetch. Every request leaves the page here and must match one of three
 * exact URL shapes for the parsed run.
 * @param {RunTarget} t
 * @returns {(url: string, init: RequestInit) => Promise<Response>}
 */
function guardedFetch(t) {
  const base = `https://api.github.com/repos/${t.owner}/${t.repo}/actions/runs/${t.runId}`;
  /** @param {string} url */
  const allowed = (url) => {
    if (url === base) return true;
    if (!url.startsWith(`${base}/attempts/`)) return false;
    return /^[1-9][0-9]{0,15}(?:\/jobs\?per_page=100&page=(?:[1-9]|10))?$/.test(url.slice(base.length + '/attempts/'.length));
  };
  return async (url, init) => {
    if (!allowed(url)) throw new Error('blocked request');
    const response = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: init.signal,
      headers: { accept: 'application/vnd.github+json' },
    });
    const remaining = Number(response.headers.get('x-ratelimit-remaining'));
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    if (response.headers.get('x-ratelimit-remaining') !== null && Number.isSafeInteger(remaining) && remaining >= 0) rate.remaining = remaining;
    if (response.headers.get('x-ratelimit-reset') !== null && Number.isSafeInteger(reset) && reset > 0 && Number.isFinite(new Date(reset * 1000).getTime())) rate.reset = reset;
    const contentType = response.headers.get('content-type') ?? '';
    if (response.type !== 'cors' || response.redirected || response.url !== url || (response.status === 200 && !/^application\/json/i.test(contentType))) {
      await response.body?.cancel().catch(() => {});
      throw new Error('unexpected response');
    }
    return response;
  };
}

/** @returns {import('./core/capture-core.mjs').CaptureOptions} */
function captureOptions() {
  if (!target) throw new Error('no target');
  return {
    fetch: guardedFetch(target),
    headers: { accept: 'application/vnd.github+json' },
    rateLimitAdvice: RATE_ADVICE,
    networkAdvice: NETWORK_ADVICE,
  };
}

/** @param {unknown} e */
function reportFailure(e) {
  clearSession();
  say(e instanceof CaptureError ? `${e.message} ${e.hint ?? ''}`.trim() : 'Unexpected failure. Nothing was captured.');
}

/**
 * @param {AttemptPair} pair
 * @param {number} latest
 */
function showPair(pair, latest) {
  const { candidates, excluded } = analyzeCandidates(pair);
  const priorN = Number(pair.prior.run_attempt);
  const laterN = Number(pair.later.run_attempt);
  session = { latest, pair, readAt: new Date().toISOString(), candidates, excluded };
  priorInput.value = String(priorN);
  laterInput.value = String(laterN);
  priorInput.max = String(latest);
  laterInput.max = String(latest);
  setText(
    readAtText,
    `Read at ${session.readAt} (device clock). Attempt ${priorN}: ${show(pair.prior.status)}, started ${show(pair.prior.run_started_at)}. Attempt ${laterN}: ${show(pair.later.status)}, started ${show(pair.later.run_started_at)}.`,
  );
  clearCandidates();
  for (const c of candidates) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'job';
    radio.value = String(c.laterJobId);
    const text = document.createElement('span');
    const laterJob = pair.laterJobs.flatMap((p) => p.jobs).find((j) => j.id === c.laterJobId);
    const ms = Date.parse(String(laterJob?.completed_at)) - Date.parse(String(laterJob?.started_at));
    const duration = Number.isFinite(ms) && ms >= 0 ? `${Math.round(ms / 1000)} s` : 'unknown';
    setText(text, ` ${show(c.name)} (attempt ${priorN} job ${show(c.priorJobId)}, attempt ${laterN} job ${show(c.laterJobId)}, ${duration})`);
    label.append(radio, text);
    candidatesBox.append(label);
  }
  if (candidates.length === 1) candidatesBox.querySelector('input')?.setAttribute('checked', '');
  for (const x of excluded) {
    const item = document.createElement('li');
    setText(item, `Excluded: ${show(x.name)} (name appears ${Math.max(x.priorCount, x.laterCount)} times)`);
    excludedList.append(item);
  }
  excludedList.hidden = excluded.length === 0;
  if (candidates.length === 0) {
    say(
      pair.later.status !== 'completed'
        ? `Attempt ${laterN} is still running. Try again after it finishes.`
        : `No job is verified as failed in attempt ${priorN} and passed in attempt ${laterN}.`,
    );
  } else {
    say(candidates.length === 1 ? 'One verified failed-to-passed job. Prepare the file to continue.' : 'Several verified failed-to-passed jobs. Choose one.');
  }
}

async function onRead() {
  if (!target || busy) return;
  clearSession();
  busy = true;
  render();
  say('Reading from api.github.com…');
  try {
    const { latest, pair } = await fetchSuggestion(target, captureOptions());
    if (pair === null) {
      session = { latest, pair: null, readAt: new Date().toISOString(), candidates: [], excluded: [] };
      say('This run has no rerun attempt. Nothing to download.');
    } else {
      showPair(pair, latest);
    }
  } catch (e) {
    reportFailure(e);
  } finally {
    busy = false;
    render();
  }
}

async function onReread() {
  const pair = readPairInputs();
  if (!target || !session || !pair || busy) return;
  const { latest } = session;
  clearSession();
  busy = true;
  render();
  say('Reading from api.github.com…');
  try {
    const next = await fetchPair(target, pair.prior, pair.later, captureOptions());
    showPair(next, latest);
  } catch (e) {
    reportFailure(e);
  } finally {
    busy = false;
    render();
  }
}

function onPrepare() {
  const selected = candidatesBox.querySelector('input[type="radio"]:checked');
  if (!target || !session?.pair || !(selected instanceof HTMLInputElement)) return;
  clearPrepared();
  const candidate = session.candidates.find((c) => String(c.laterJobId) === selected.value);
  if (!candidate) return;
  try {
    const bundle = { ...session.pair, jobName: candidate.name };
    const result = verifyBundle(bundle);
    if (result.status !== 'success' || result.jobId !== candidate.laterJobId) {
      throw new CaptureError('The validator did not confirm a passed rerun job.', 'Nothing is offered.');
    }
    const text = serializeBundle(bundle);
    prepared = {
      text,
      filename: `capture-run-${target.runId}-a${Number(bundle.prior.run_attempt)}-a${Number(bundle.later.run_attempt)}.json`,
    };
    say(
      `Validator accepted job ${show(result.jobId)}. Save the file, then open Proof Before Merge in Crew, expand "Inspect a GitHub Actions rerun" and choose it. This is unauthenticated public data, not proof of origin or merge approval.`,
    );
  } catch (e) {
    say(e instanceof CaptureError ? `${e.message} ${e.hint ?? ''}`.trim() : 'Unexpected failure. Nothing is offered.');
  }
  render();
}

function onAudit() {
  if (!target || !session?.pair || busy) return;
  clearPrepared();
  const { pair } = session;
  try {
    const text = serializeRunAudit(pair);
    prepared = {
      text,
      filename: `capture-run-${target.runId}-a${Number(pair.prior.run_attempt)}-a${Number(pair.later.run_attempt)}-audit.json`,
    };
    say(
      'Run audit file ready. It lists both attempts with no job chosen. In Crew, open "Inspect a GitHub Actions rerun" and choose it. This is unauthenticated public data, not proof of origin, completeness or merge approval.',
    );
    render();
    onSave();
  } catch (e) {
    say(e instanceof CaptureError ? `${e.message} ${e.hint ?? ''}`.trim() : 'Unexpected failure. Nothing is offered.');
    render();
  }
}

function onSave() {
  if (!prepared) return;
  const url = URL.createObjectURL(new Blob([prepared.text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = prepared.filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function onShowText() {
  if (!prepared) return;
  fallbackText.value = prepared.text;
  fallbackText.hidden = false;
}

function onPairEdit() {
  if (session) session = { ...session, pair: null };
  clearPrepared();
  clearCandidates();
  say('Attempts changed. Read them again to continue.');
  render();
}

urlInput.addEventListener('input', onUrlInput);
readButton.addEventListener('click', onRead);
rereadButton.addEventListener('click', onReread);
priorInput.addEventListener('input', onPairEdit);
laterInput.addEventListener('input', onPairEdit);
candidatesBox.addEventListener('change', () => {
  clearPrepared();
  render();
});
prepareButton.addEventListener('click', onPrepare);
auditButton.addEventListener('click', onAudit);
saveButton.addEventListener('click', onSave);
showTextButton.addEventListener('click', onShowText);

onUrlInput();
