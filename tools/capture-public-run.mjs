#!/usr/bin/env node
// Read-only capture of public GitHub Actions attempt evidence.
// Unauthenticated GET requests to fixed api.github.com paths only. No token,
// upload, logs, command execution or redirects. The output is a local bundle
// for the offline validator; it is not authentication and not merge approval.
// The capture logic lives in capture-core.mjs, which the local importer shares.

import { pathToFileURL } from 'node:url';
import {
  CaptureError,
  LIMITS,
  MAX_OUTPUT_BYTES,
  USAGE,
  captureRun as captureRunCore,
  parseRunUrl,
  safeInt,
  serializeBundle,
} from './capture-core.mjs';

export { LIMITS, MAX_OUTPUT_BYTES, CaptureError, parseRunUrl, serializeBundle };

const CLI_HEADERS = Object.freeze({
  accept: 'application/vnd.github+json',
  'x-github-api-version': '2022-11-28',
  'user-agent': 'proof-before-merge-capture',
});

export function parseArgs(argv) {
  const args = [...argv];
  const url = args.shift();
  if (!url || url.startsWith('--')) throw new CaptureError('Missing run URL.', USAGE);
  const seen = {};
  while (args.length) {
    const flag = args.shift();
    if (!['--prior', '--later', '--job'].includes(flag)) throw new CaptureError('Unknown argument.', USAGE);
    if (flag in seen) throw new CaptureError(`${flag} given twice.`, USAGE);
    if (!args.length) throw new CaptureError(`${flag} needs a value.`, USAGE);
    seen[flag] = args.shift();
  }
  if (!('--prior' in seen) || !('--later' in seen)) throw new CaptureError('--prior and --later attempt numbers are required.', USAGE);
  const prior = safeInt(seen['--prior'], '--prior');
  const later = safeInt(seen['--later'], '--later');
  if (later <= prior) throw new CaptureError('--later must be greater than --prior.', USAGE);
  let job;
  if ('--job' in seen) {
    job = seen['--job'];
    if (job === '' || job.length > 256) throw new CaptureError('--job must be 1-256 characters.', USAGE);
  }
  return { ...parseRunUrl(url), prior, later, job };
}

export function captureRun(args, { fetch: fetchImpl = globalThis.fetch } = {}) {
  return captureRunCore(args, { fetch: fetchImpl, headers: { ...CLI_HEADERS } });
}

export async function main(argv, io = {}) {
  const out = io.stdout ?? ((s) => process.stdout.write(s));
  const err = io.stderr ?? ((s) => process.stderr.write(s));
  try {
    const args = parseArgs(argv);
    const { bundle, result, note } = await captureRun(args, { fetch: io.fetch });
    const text = serializeBundle(bundle);
    if (note) err(`${note}\n`);
    err(
      `Validator accepted run ${result.runId} attempt ${result.attempt} job ${result.jobId} (${result.status}). ` +
        'This is unauthenticated public data, not proof of origin or merge approval.\n',
    );
    out(text);
    return 0;
  } catch (e) {
    if (e instanceof CaptureError) {
      err(`Error: ${e.message}\n${e.hint ? `Next: ${e.hint}\n` : ''}`);
      return e.code;
    }
    err('Error: unexpected failure. Nothing was captured.\n');
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
