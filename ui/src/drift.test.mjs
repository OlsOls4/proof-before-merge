import { test } from "node:test";
import assert from "node:assert/strict";
import { diagnosePlanDrift } from "../dist/drift.mjs";

const C1 = "a".repeat(40);
const C2 = "b".repeat(40);

function report(commit, planned, results, toolchain = "node-22") {
  return {
    schemaVersion: 1,
    commit,
    toolchain,
    planned,
    results: results.map(([id, status]) => ({ id, status })),
  };
}

test("identical plans give empty drift", () => {
  const r = report(C1, ["a", "b"], [["a", "passed"]]);
  assert.deepEqual(diagnosePlanDrift(r, report(C2, ["b", "a"], [])), {
    removed: [],
    added: [],
  });
});

test("reports removed and added IDs with per-side status, sorted", () => {
  const base = report(C1, ["z", "a", "m", "keep"], [
    ["z", "failed"],
    ["a", "passed"],
    ["keep", "passed"],
  ]);
  const cand = report(C2, ["keep", "y", "B"], [
    ["y", "skipped"],
    ["keep", "failed"],
  ]);
  assert.deepEqual(diagnosePlanDrift(base, cand), {
    removed: [
      { id: "a", base: "passed" },
      { id: "m", base: "missing" },
      { id: "z", base: "failed" },
    ],
    added: [
      { id: "B", candidate: "missing" },
      { id: "y", candidate: "skipped" },
    ],
  });
});

test("ASCII ordering puts uppercase before lowercase", () => {
  const base = report(C1, ["x"], []);
  const cand = report(C2, ["b", "B", "a", "A"], []);
  assert.deepEqual(
    diagnosePlanDrift(base, cand).added.map((e) => e.id),
    ["A", "B", "a", "b"],
  );
});

test("different toolchains still produce separate observations, no verdict", () => {
  const out = diagnosePlanDrift(
    report(C1, ["a"], [["a", "passed"]], "node-20"),
    report(C2, ["b"], [["b", "failed"]], "node-22"),
  );
  assert.deepEqual(out, {
    removed: [{ id: "a", base: "passed" }],
    added: [{ id: "b", candidate: "failed" }],
  });
  assert.deepEqual(Object.keys(out).sort(), ["added", "removed"]);
});

test("does not mutate inputs", () => {
  const base = report(C1, ["b", "a"], [["a", "passed"]]);
  const cand = report(C2, ["c"], []);
  const snap = structuredClone([base, cand]);
  diagnosePlanDrift(base, cand);
  assert.deepEqual([base, cand], snap);
});

test("rejects invalid reports", () => {
  const ok = report(C1, ["a"], []);
  assert.throws(() => diagnosePlanDrift({ ...ok, schemaVersion: 2 }, ok));
  assert.throws(() => diagnosePlanDrift(ok, { ...ok, planned: [] }));
});

test("scales to MAX_IDS", () => {
  const ids = Array.from({ length: 2000 }, (_, i) => `t${String(i).padStart(4, "0")}`);
  const base = report(C1, ids, ids.map((id) => [id, "passed"]));
  const cand = report(C2, ["only"], []);
  const out = diagnosePlanDrift(base, cand);
  assert.equal(out.removed.length, 2000);
  assert.equal(out.removed[0].id, "t0000");
  assert.equal(out.removed[1999].id, "t1999");
  assert.deepEqual(out.added, [{ id: "only", candidate: "missing" }]);
});
