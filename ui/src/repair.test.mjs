import test from "node:test";
import assert from "node:assert/strict";
import { applyRerun, eligibleRerunIds } from "../dist/repair.mjs";
import { compareReports } from "../dist/compare.mjs";

const C1 = "a".repeat(40);
const C2 = "b".repeat(40);
const TC = "node@22";

function report(commit, results, planned = ["a", "b", "c", "d"], toolchain = TC) {
  return {
    schemaVersion: 1,
    commit,
    toolchain,
    planned,
    results: Object.entries(results).map(([id, status]) => ({ id, status })),
  };
}

function receipt(results, over = {}) {
  return JSON.stringify({
    schemaVersion: 1,
    kind: "targeted-rerun",
    candidateCommit: C2,
    toolchain: TC,
    results,
    ...over,
  });
}

// a: new-failure, b: skipped (unverified), c: candidate absent (unverified), d: passed
const base = report(C1, { a: "passed", b: "passed", c: "passed", d: "passed" });
const cand = report(C2, { a: "failed", b: "skipped", d: "passed" });

test("eligibleRerunIds selects open new-failure and unverified rows", () => {
  const rows = [
    { id: "nf", base: "passed", candidate: "failed", kind: "new-failure" },
    { id: "sk", base: "passed", candidate: "skipped", kind: "unverified" },
    { id: "ab", base: "passed", candidate: "missing", kind: "unverified" },
    { id: "ef", base: "failed", candidate: "failed", kind: "existing-failure" },
    { id: "fx", base: "failed", candidate: "passed", kind: "fixed" },
    { id: "ok", base: "passed", candidate: "passed", kind: "passed" },
    { id: "bm", base: "missing", candidate: "passed", kind: "unverified" },
  ];
  assert.deepEqual(eligibleRerunIds(rows), ["nf", "sk", "ab"]);
});

test("all reruns pass", () => {
  const out = applyRerun(base, cand, receipt([
    { id: "a", status: "passed" },
    { id: "b", status: "passed" },
    { id: "c", status: "passed" },
  ]));
  assert.equal(out.progressed, 3);
  assert.equal(out.remaining, 0);
  assert.equal(out.outcomes.length, 3);
});

test("skipped and failed reruns are partial progress", () => {
  const out = applyRerun(base, cand, receipt([
    { id: "a", status: "failed" },
    { id: "b", status: "skipped" },
    { id: "c", status: "passed" },
  ]));
  assert.equal(out.progressed, 1);
  assert.equal(out.remaining, 2);
  assert.deepEqual(out.outcomes.map((o) => o.status), ["failed", "skipped", "passed"]);
});

test("subset receipt leaves the rest remaining", () => {
  const out = applyRerun(base, cand, receipt([{ id: "a", status: "passed" }]));
  assert.equal(out.progressed, 1);
  assert.equal(out.remaining, 2);
});

test("originals are not modified", () => {
  const b = structuredClone(base);
  const c = structuredClone(cand);
  applyRerun(b, c, receipt([{ id: "a", status: "passed" }]));
  assert.deepEqual(b, base);
  assert.deepEqual(c, cand);
});

test("wrong commit rejects", () => {
  assert.throws(() => applyRerun(base, cand, receipt([{ id: "a", status: "passed" }], { candidateCommit: C1 })));
});

test("wrong toolchain rejects", () => {
  assert.throws(() => applyRerun(base, cand, receipt([{ id: "a", status: "passed" }], { toolchain: "node@20" })));
});

test("duplicate ids reject the whole receipt", () => {
  assert.throws(() => applyRerun(base, cand, receipt([
    { id: "a", status: "passed" },
    { id: "a", status: "failed" },
  ])), /duplicate/);
});

test("candidate pass with missing base is not eligible", () => {
  const b = report(C1, { a: "passed", b: "passed", c: "passed" }, ["a", "b", "c", "d"]);
  const c = report(C2, { a: "failed", b: "passed", c: "passed", d: "passed" });
  assert.equal(compareReports(b, c).rows.find((r) => r.id === "d").kind, "unverified");
  assert.throws(() => applyRerun(b, c, receipt([{ id: "d", status: "passed" }])), /not eligible/);
});

test("existing failure and healthy rows are not eligible", () => {
  const b = report(C1, { a: "failed", b: "passed", c: "passed", d: "passed" });
  const c = report(C2, { a: "failed", b: "passed", c: "failed", d: "passed" });
  assert.throws(() => applyRerun(b, c, receipt([{ id: "a", status: "passed" }])), /not eligible/);
  assert.throws(() => applyRerun(b, c, receipt([{ id: "b", status: "passed" }])), /not eligible/);
  const ok = applyRerun(b, c, receipt([{ id: "c", status: "passed" }]));
  assert.equal(ok.remaining, 0);
});

test("incomparable reports reject", () => {
  const otherEnv = report(C1, { a: "passed" }, ["a", "b", "c", "d"], "node@20");
  assert.throws(() => applyRerun(otherEnv, cand, receipt([{ id: "a", status: "passed" }])));
  const otherPlan = report(C1, { a: "passed" }, ["a", "b"]);
  assert.throws(() => applyRerun(otherPlan, cand, receipt([{ id: "a", status: "passed" }])));
});

test("unknown id rejects", () => {
  assert.throws(() => applyRerun(base, cand, receipt([{ id: "zzz", status: "passed" }])), /not eligible/);
});

test("blank or empty results reject", () => {
  assert.throws(() => applyRerun(base, cand, receipt([])));
  assert.throws(() => applyRerun(base, cand, receipt([{ id: "", status: "passed" }])));
});

test("invalid schema rejects", () => {
  const r = [{ id: "a", status: "passed" }];
  assert.throws(() => applyRerun(base, cand, receipt(r, { schemaVersion: 2 })));
  assert.throws(() => applyRerun(base, cand, receipt(r, { kind: "other" })));
  assert.throws(() => applyRerun(base, cand, receipt(r, { extra: 1 })));
  assert.throws(() => applyRerun(base, cand, receipt([{ id: "a", status: "ok" }])));
  assert.throws(() => applyRerun(base, cand, receipt([{ id: "a", status: "passed", x: 1 }])));
  assert.throws(() => applyRerun(base, cand, receipt([{ id: "a" }])));
  assert.throws(() => applyRerun(base, cand, "[]"));
  assert.throws(() => applyRerun(base, cand, "{not json"));
  assert.throws(() => applyRerun(base, cand, JSON.stringify({ schemaVersion: 1, kind: "targeted-rerun", candidateCommit: C2, results: r })));
});

test("oversize receipt rejects before parsing", () => {
  assert.throws(() => applyRerun(base, cand, " ".repeat(1024 * 1024 + 1)), /exceeds/);
});
