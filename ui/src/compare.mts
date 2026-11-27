// Proof Before Merge: pure comparison core. No I/O, no dependencies.
// Uses only erasable TypeScript syntax so Node can strip types.
// Output describes observed test statuses only. It makes no claim of
// causality or attestation.

export type Status = "passed" | "failed" | "skipped";
export type CellStatus = Status | "missing";
export type Kind =
  | "new-failure"
  | "existing-failure"
  | "fixed"
  | "passed"
  | "unverified";

export interface TestResult {
  id: string;
  status: Status;
}

export interface Report {
  schemaVersion: 1;
  commit: string;
  toolchain: string;
  planned: string[];
  results: TestResult[];
}

export interface Row {
  id: string;
  base: CellStatus;
  candidate: CellStatus;
  kind: Kind;
}

export interface Comparison {
  comparable: boolean;
  reason: string | null;
  rows: Row[];
}

export const MAX_REPORT_BYTES = 1024 * 1024;
export const MAX_IDS = 2000;

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const COMMIT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TOOLCHAIN_RE = /^[A-Za-z0-9][A-Za-z0-9._:+@/-]{0,119}$/;
const TOP_KEYS = ["schemaVersion", "commit", "toolchain", "planned", "results"];
const RESULT_KEYS = ["id", "status"];

function isRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function checkKeys(obj: Record<string, unknown>, allowed: string[], where: string): void {
  const own = Object.getOwnPropertyNames(obj);
  for (const key of own) {
    if (!allowed.includes(key)) {
      throw new Error(`${where}: unexpected field ${JSON.stringify(key.slice(0, 40))}`);
    }
  }
  for (const key of allowed) {
    if (!Object.hasOwn(obj, key)) throw new Error(`${where}: missing field "${key}"`);
  }
}

function checkId(v: unknown, where: string): string {
  if (typeof v !== "string") throw new Error(`${where}: id must be a string`);
  if (!ID_RE.test(v)) {
    throw new Error(`${where}: invalid test ID ${JSON.stringify(v.slice(0, 40))}`);
  }
  return v;
}

/** Validate an already-parsed value against the evidence contract. */
export function validateReport(value: unknown): Report {
  if (!isRecord(value)) throw new Error("report must be a JSON object");
  checkKeys(value, TOP_KEYS, "report");
  if (value.schemaVersion !== 1) throw new Error("schemaVersion must be 1");
  const commit = value.commit;
  if (typeof commit !== "string" || !COMMIT_RE.test(commit)) {
    throw new Error("commit must be 40 or 64 lowercase hexadecimal characters");
  }
  const toolchain = value.toolchain;
  if (typeof toolchain !== "string" || !TOOLCHAIN_RE.test(toolchain)) {
    throw new Error(
      "toolchain must be 1-120 characters of letters, digits and . _ : + @ / - , starting with a letter or digit",
    );
  }
  const plannedRaw = value.planned;
  if (!Array.isArray(plannedRaw)) throw new Error("planned must be an array");
  if (plannedRaw.length === 0) throw new Error("planned must contain at least one check");
  if (plannedRaw.length > MAX_IDS) throw new Error(`planned has more than ${MAX_IDS} IDs`);
  const planned: string[] = [];
  const plannedSet = new Set<string>();
  for (let i = 0; i < plannedRaw.length; i++) {
    const id = checkId(plannedRaw[i], `planned[${i}]`);
    if (plannedSet.has(id)) throw new Error(`planned[${i}]: duplicate planned ID ${id}`);
    plannedSet.add(id);
    planned.push(id);
  }
  const resultsRaw = value.results;
  if (!Array.isArray(resultsRaw)) throw new Error("results must be an array");
  if (resultsRaw.length > MAX_IDS) throw new Error(`results has more than ${MAX_IDS} records`);
  const results: TestResult[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < resultsRaw.length; i++) {
    const where = `results[${i}]`;
    const r: unknown = resultsRaw[i];
    if (!isRecord(r)) throw new Error(`${where}: must be an object`);
    checkKeys(r, RESULT_KEYS, where);
    const id = checkId(r.id, where);
    const status = r.status;
    if (status !== "passed" && status !== "failed" && status !== "skipped") {
      throw new Error(`${where}: status must be "passed", "failed" or "skipped"`);
    }
    if (seen.has(id)) throw new Error(`${where}: duplicate result for ${id}`);
    if (!plannedSet.has(id)) throw new Error(`${where}: result for unplanned test ${id}`);
    seen.add(id);
    results.push({ id, status });
  }
  return { schemaVersion: 1, commit, toolchain, planned, results };
}

/** Parse and validate report text. Throws a descriptive Error. */
export function parseReport(text: string): Report {
  if (typeof text !== "string") throw new Error("report text must be a string");
  // Size check happens before any parsing. UTF-8 bytes never fewer than
  // UTF-16 code units, and never more than 3x, so test cheaply first.
  if (text.length > MAX_REPORT_BYTES) {
    throw new Error(`report exceeds ${MAX_REPORT_BYTES} bytes`);
  }
  if (new TextEncoder().encode(text).length > MAX_REPORT_BYTES) {
    throw new Error(`report exceeds ${MAX_REPORT_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "unknown error";
    throw new Error(`report is not valid JSON: ${msg}`);
  }
  return validateReport(parsed);
}

function classify(base: CellStatus, candidate: CellStatus): Kind {
  const bOk = base === "passed" || base === "failed";
  const cOk = candidate === "passed" || candidate === "failed";
  if (!bOk || !cOk) return "unverified";
  if (candidate === "failed") return base === "failed" ? "existing-failure" : "new-failure";
  return base === "failed" ? "fixed" : "passed";
}

function refuse(reason: string): Comparison {
  return { comparable: false, reason, rows: [] };
}

/** Compare base and candidate evidence. Rows follow candidate planned order. */
export function compareReports(base: Report, candidate: Report): Comparison {
  const b = validateReport(base);
  const c = validateReport(candidate);
  if (/^(unknown|unspecified|n\/a)$/i.test(b.toolchain) ||
      /^(unknown|unspecified|n\/a)$/i.test(c.toolchain)) {
    return refuse("Toolchain is unknown; supply evidence for matching environments.");
  }
  if (b.toolchain !== c.toolchain) {
    return refuse(
      `Toolchain differs (base ${b.toolchain}, candidate ${c.toolchain}); runs are not comparable.`,
    );
  }
  const bSet = new Set(b.planned);
  const cSet = new Set(c.planned);
  let same = bSet.size === cSet.size;
  if (same) {
    for (const id of bSet) {
      if (!cSet.has(id)) {
        same = false;
        break;
      }
    }
  }
  if (!same) return refuse("Planned test sets differ; runs are not comparable.");

  const bMap = new Map<string, Status>();
  for (const r of b.results) bMap.set(r.id, r.status);
  const cMap = new Map<string, Status>();
  for (const r of c.results) cMap.set(r.id, r.status);

  const rows: Row[] = c.planned.map((id) => {
    const bs: CellStatus = bMap.get(id) ?? "missing";
    const cs: CellStatus = cMap.get(id) ?? "missing";
    return { id, base: bs, candidate: cs, kind: classify(bs, cs) };
  });
  return { comparable: true, reason: null, rows };
}
