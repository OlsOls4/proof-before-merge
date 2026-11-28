#!/usr/bin/env node
// Stages byte-identical copies of the shared core and the unchanged validator
// into importer/core/. No transformation, no dependencies. The copies are build
// output (importer/.gitignore ignores them).
//
//   node tools/build-importer.mjs          copy, then verify digests
//   node tools/build-importer.mjs --check  verify existing copies only

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Fixed list, fixed order. */
export const STAGED_FILES = Object.freeze(['capture-core.mjs', 'verify-github-attempt.mjs']);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE_DIR = join(root, 'tools');
export const TARGET_DIR = join(root, 'importer', 'core');

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * @param {{ check?: boolean, sourceDir?: string, targetDir?: string }} [options]
 * @returns {{ name: string, sha256: string }[]} digests of the verified copies
 */
export function buildImporter({ check = false, sourceDir = SOURCE_DIR, targetDir = TARGET_DIR } = {}) {
  if (!check) mkdirSync(targetDir, { recursive: true });
  return STAGED_FILES.map((name) => {
    const source = readFileSync(join(sourceDir, name));
    if (!check) writeFileSync(join(targetDir, name), source);
    let copy;
    try {
      copy = readFileSync(join(targetDir, name));
    } catch {
      throw new Error(`importer/core/${name} is missing. Run: node tools/build-importer.mjs`);
    }
    const digest = sha256(source);
    if (sha256(copy) !== digest) throw new Error(`importer/core/${name} differs from tools/${name}. Run: node tools/build-importer.mjs`);
    return { name, sha256: digest };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    for (const { name, sha256: digest } of buildImporter({ check: process.argv.includes('--check') })) {
      process.stdout.write(`${digest}  importer/core/${name}\n`);
    }
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : 'build failed'}\n`);
    process.exitCode = 1;
  }
}
