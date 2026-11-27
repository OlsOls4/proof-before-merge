#!/usr/bin/env node
// Offline converter: Boot the Attic dev-gate raw JSON -> normalized evidence JSON.
// Usage: node normalize-boot-report.mjs INPUT --toolchain FINGERPRINT
// Reads one bounded file, writes one JSON document to stdout. It never runs,
// fetches, or infers anything, and never copies raw logs, commands, or paths.

import { openSync, readSync, closeSync, fstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MAX_INPUT_BYTES = 4 * 1024 * 1024;
export const MAX_IDS = 2000;
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const TOOLCHAIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:+@/-]{0,119}$/;
const COMMIT_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SKIPPED_RAW_STATUSES = new Set(['incomplete_skips', 'incomplete_no_tests', 'timeout']);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function has(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function checkToolchain(toolchain) {
  if (typeof toolchain !== 'string' || toolchain.length < 1 || toolchain.length > 120) {
    throw new Error('toolchain must be a string of 1..120 characters');
  }
  if (!TOOLCHAIN_PATTERN.test(toolchain) || toolchain.includes('..')) {
    throw new Error('toolchain must be a portable identifier (letters, digits, . _ : + @ / -)');
  }
  return toolchain;
}

function checkId(id, where) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new Error(`${where}: id is not a valid stable test ID`);
  }
  return id;
}

/** Convert a parsed raw dev-gate report into the normalized evidence shape. */
export function normalizeBootReport(input, toolchain) {
  checkToolchain(toolchain);
  if (!isPlainObject(input)) throw new Error('raw report must be a JSON object');
  if (input.schemaVersion !== 1) throw new Error('raw report schemaVersion must be 1');
  if (!['passed', 'failed', 'running', 'interrupted'].includes(input.status)) {
    throw new Error('raw report has unknown aggregate status');
  }

  const source = input.source;
  if (!isPlainObject(source)) throw new Error('raw report source must be an object');
  if (typeof source.commit !== 'string' || !COMMIT_PATTERN.test(source.commit)) {
    throw new Error('source.commit must be 40 or 64 lowercase hexadecimal characters');
  }
  if (source.dirty !== false) {
    throw new Error('source.dirty must be false; evidence from a dirty tree is not tied to the commit');
  }

  const plannedSuites = input.plannedSuites;
  if (!Array.isArray(plannedSuites) || plannedSuites.length === 0) {
    throw new Error('plannedSuites must be a non-empty array');
  }
  if (plannedSuites.length > MAX_IDS) throw new Error(`plannedSuites exceeds ${MAX_IDS} entries`);
  const planned = [];
  const plannedSet = new Set();
  plannedSuites.forEach((entry, i) => {
    if (!isPlainObject(entry)) throw new Error(`plannedSuites[${i}] must be an object`);
    const name = checkId(entry.name, `plannedSuites[${i}]`);
    if (plannedSet.has(name)) throw new Error(`plannedSuites has duplicate name: ${name}`);
    plannedSet.add(name);
    planned.push(name);
  });

  const suites = input.suites;
  if (!Array.isArray(suites)) throw new Error('suites must be an array');
  if (suites.length > MAX_IDS) throw new Error(`suites exceeds ${MAX_IDS} entries`);
  const byId = new Map();
  suites.forEach((entry, i) => {
    if (!isPlainObject(entry)) throw new Error(`suites[${i}] must be an object`);
    const name = checkId(entry.name, `suites[${i}]`);
    if (!plannedSet.has(name)) throw new Error(`suites[${i}] is not in the plan: ${name}`);
    if (byId.has(name)) throw new Error(`suites has duplicate result for: ${name}`);
    const raw = entry.status;
    if (typeof raw !== 'string') throw new Error(`suites[${i}] status must be a string`);
    const exit = entry.exitCode;
    const exitIsInt = Number.isInteger(exit);
    let status;
    if (raw === 'passed') {
      status = exitIsInt && exit === 0 ? 'passed' : 'skipped';
    } else if (raw === 'failed') {
      status = exitIsInt && exit !== 0 ? 'failed' : 'skipped';
    } else if (SKIPPED_RAW_STATUSES.has(raw)) {
      status = 'skipped';
    } else {
      throw new Error(`suites[${i}] has unknown status`);
    }
    byId.set(name, status);
  });

  const results = [];
  for (const id of planned) {
    if (byId.has(id)) results.push({ id, status: byId.get(id) });
  }
  const allChecksPassed = results.length === planned.length && results.every(row => row.status === 'passed');
  if (allChecksPassed !== (input.status === 'passed')) {
    throw new Error('aggregate status and observed checks disagree; cannot preserve the gate verdict');
  }

  return {
    schemaVersion: 1,
    commit: source.commit,
    toolchain,
    planned,
    results,
  };
}

function readBounded(path) {
  const fd = openSync(path, 'r');
  try {
    if (!fstatSync(fd).isFile()) throw new Error('input is not a regular file');
    const buf = Buffer.alloc(MAX_INPUT_BYTES + 1);
    let total = 0;
    while (total < buf.length) {
      const n = readSync(fd, buf, total, buf.length - total, null);
      if (n === 0) break;
      total += n;
    }
    if (total > MAX_INPUT_BYTES) throw new Error('input exceeds 4 MiB');
    return buf.subarray(0, total).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** Parse CLI args strictly: INPUT --toolchain FINGERPRINT (either order). */
export function parseArgs(argv) {
  let input = null;
  let toolchain = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--toolchain') {
      if (toolchain !== null || i + 1 >= argv.length) throw new Error('usage: --toolchain needs one value');
      toolchain = argv[++i];
    } else if (a.startsWith('--')) {
      throw new Error('usage: unknown option');
    } else if (input === null) {
      input = a;
    } else {
      throw new Error('usage: exactly one INPUT file allowed');
    }
  }
  if (input === null || toolchain === null) {
    throw new Error('usage: node normalize-boot-report.mjs INPUT --toolchain FINGERPRINT');
  }
  return { input, toolchain: checkToolchain(toolchain) };
}

/** Run the CLI logic and return the JSON text for stdout. */
export function main(argv) {
  const { input, toolchain } = parseArgs(argv);
  const text = readBounded(input);
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('input is not valid JSON');
  }
  return JSON.stringify(normalizeBootReport(raw, toolchain)) + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(main(process.argv.slice(2)));
  } catch (e) {
    process.stderr.write(`error: ${e.message}\n`);
    process.exitCode = 1;
  }
}
