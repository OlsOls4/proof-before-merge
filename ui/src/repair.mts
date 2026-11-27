// Proof Before Merge: targeted rerun receipt application. Pure, no I/O.
// Reports observed statuses only. It does not produce a gate verdict and
// never modifies the original reports.

import { compareReports, MAX_IDS, MAX_REPORT_BYTES } from "./compare.mjs";
import type { Report, Row, Status } from "./compare.mjs";

export interface RerunOutcome {
  id: string;
  status: Status;
}

export interface RerunSummary {
  outcomes: RerunOutcome[];
  progressed: number;
  remaining: number;
}

const RECEIPT_KEYS = ["schemaVersion", "kind", "candidateCommit", "toolchain", "results"];
const RESULT_KEYS = ["id", "status"];

function isRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function checkKeys(obj: Record<string, unknown>, allowed: string[], where: string): void {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (!allowed.includes(key)) {
      throw new Error(`${where}: unexpected field ${JSON.stringify(key.slice(0, 40))}`);
    }
  }
  for (const key of allowed) {
    if (!Object.hasOwn(obj, key)) throw new Error(`${where}: missing field "${key}"`);
  }
}

/** IDs of rows eligible for targeted rerun, in row order. */
export function eligibleRerunIds(rows: Row[]): string[] {
  const ids: string[] = [];
  for (const row of rows) {
    const candidateOpen =
      row.candidate === "missing" || row.candidate === "skipped" || row.candidate === "failed";
    const kindOpen = row.kind === "new-failure" || row.kind === "unverified";
    if (candidateOpen && kindOpen) ids.push(row.id);
  }
  return ids;
}

/** Apply a targeted rerun receipt. Throws an Error and applies nothing if any part is invalid. */
export function applyRerun(base: Report, candidate: Report, text: string): RerunSummary {
  if (typeof text !== "string") throw new Error("receipt text must be a string");
  if (text.length > MAX_REPORT_BYTES || new TextEncoder().encode(text).length > MAX_REPORT_BYTES) {
    throw new Error(`receipt exceeds ${MAX_REPORT_BYTES} bytes`);
  }
  const comparison = compareReports(base, candidate);
  if (!comparison.comparable) {
    throw new Error(comparison.reason ?? "reports are not comparable");
  }
  const eligible = eligibleRerunIds(comparison.rows);
  const eligibleSet = new Set(eligible);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "unknown error";
    throw new Error(`receipt is not valid JSON: ${msg}`);
  }
  if (!isRecord(parsed)) throw new Error("receipt must be a JSON object");
  checkKeys(parsed, RECEIPT_KEYS, "receipt");
  if (parsed.schemaVersion !== 1) throw new Error("schemaVersion must be 1");
  if (parsed.kind !== "targeted-rerun") throw new Error('kind must be "targeted-rerun"');
  if (parsed.candidateCommit !== candidate.commit) {
    throw new Error("receipt candidateCommit does not match the candidate report");
  }
  if (parsed.toolchain !== candidate.toolchain) {
    throw new Error("receipt toolchain does not match the candidate report");
  }
  const raw = parsed.results;
  if (!Array.isArray(raw)) throw new Error("results must be an array");
  if (raw.length === 0) throw new Error("results must contain at least one rerun");
  if (raw.length > MAX_IDS) throw new Error(`results has more than ${MAX_IDS} records`);

  const outcomes: RerunOutcome[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const where = `results[${i}]`;
    const r: unknown = raw[i];
    if (!isRecord(r)) throw new Error(`${where}: must be an object`);
    checkKeys(r, RESULT_KEYS, where);
    const id = r.id;
    if (typeof id !== "string" || id.length === 0) {
      throw new Error(`${where}: id must be a non-empty string`);
    }
    const status = r.status;
    if (status !== "passed" && status !== "failed" && status !== "skipped") {
      throw new Error(`${where}: status must be "passed", "failed" or "skipped"`);
    }
    if (seen.has(id)) throw new Error(`${where}: duplicate rerun for ${id}`);
    if (!eligibleSet.has(id)) {
      throw new Error(`${where}: ${JSON.stringify(id.slice(0, 40))} is not eligible for rerun`);
    }
    seen.add(id);
    outcomes.push({ id, status });
  }

  const passedIds = new Set<string>();
  for (const o of outcomes) if (o.status === "passed") passedIds.add(o.id);
  return {
    outcomes,
    progressed: passedIds.size,
    remaining: eligible.length - passedIds.size,
  };
}
