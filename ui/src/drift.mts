// Proof Before Merge: planned-set drift inventory. Pure, no I/O.
// Lists IDs present in only one declared plan, with that side's observed
// status. This is an inventory only. It gives no verdict and implies no
// equivalence between the runs, which may come from different environments.

import { validateReport } from "./compare.mjs";
import type { CellStatus, Report, Status } from "./compare.mjs";

export interface PlanDrift {
  removed: { id: string; base: CellStatus }[];
  added: { id: string; candidate: CellStatus }[];
}

function statusMap(report: Report): Map<string, Status> {
  const m = new Map<string, Status>();
  for (const r of report.results) m.set(r.id, r.status);
  return m;
}

// Code-unit comparison. IDs are ASCII-only after validation.
function byId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** IDs only in base's plan (removed) or only in candidate's plan (added), sorted by ID. */
export function diagnosePlanDrift(base: Report, candidate: Report): PlanDrift {
  const b = validateReport(base);
  const c = validateReport(candidate);
  const bPlan = new Set(b.planned);
  const cPlan = new Set(c.planned);
  const bStatus = statusMap(b);
  const cStatus = statusMap(c);

  const removed: { id: string; base: CellStatus }[] = [];
  for (const id of [...bPlan].sort(byId)) {
    if (!cPlan.has(id)) removed.push({ id, base: bStatus.get(id) ?? "missing" });
  }
  const added: { id: string; candidate: CellStatus }[] = [];
  for (const id of [...cPlan].sort(byId)) {
    if (!bPlan.has(id)) added.push({ id, candidate: cStatus.get(id) ?? "missing" });
  }
  return { removed, added };
}
