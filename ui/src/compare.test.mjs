import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReport, compareReports, MAX_REPORT_BYTES } from "./compare.mts";

const C1 = "a".repeat(40);
const C2 = "b".repeat(64);
const TC = "node-24.0.0/linux-x64";

function report(over = {}) {
  return {
    schemaVersion: 1,
    commit: C1,
    toolchain: TC,
    planned: ["t1"],
    results: [{ id: "t1", status: "passed" }],
    ...over,
  };
}
const parse = (o) => parseReport(JSON.stringify(o));
const res = (id, status) => ({ id, status });

test("parses a valid report and 64-char commit", () => {
  const r = parse(report({ commit: C2 }));
  assert.equal(r.commit, C2);
  assert.deepEqual(r.results, [res("t1", "passed")]);
});

test("malformed JSON and wrong shapes are rejected", () => {
  assert.throws(() => parseReport("{nope"), /not valid JSON/);
  assert.throws(() => parseReport(""), /not valid JSON/);
  assert.throws(() => parseReport("[]"), /JSON object/);
  assert.throws(() => parseReport("null"), /JSON object/);
  assert.throws(() => parse(report({ schemaVersion: 2 })), /schemaVersion/);
  assert.throws(() => parse(report({ commit: "A".repeat(40) })), /commit/);
  assert.throws(() => parse(report({ commit: "a".repeat(39) })), /commit/);
  assert.throws(() => parse(report({ toolchain: "" })), /toolchain/);
  assert.throws(() => parse(report({ toolchain: "x".repeat(121) })), /toolchain/);
  assert.throws(() => parse(report({ toolchain: "bad toolchain\n" })), /toolchain/);
  assert.throws(() => parse(report({ results: [res("t1", "weird")] })), /status/);
  assert.throws(() => parse(report({ planned: "t1" })), /planned/);
});

test("unknown fields and prototype-collision keys are rejected", () => {
  assert.throws(() => parse(report({ log: "raw output" })), /unexpected field/);
  assert.throws(
    () => parse(report({ results: [{ id: "t1", status: "passed", log: "x" }] })),
    /unexpected field/,
  );
  const text = `{"schemaVersion":1,"commit":"${C1}","toolchain":"${TC}","planned":["t1"],"results":[],"__proto__":{"x":1}}`;
  assert.throws(() => parseReport(text), /unexpected field/);
  assert.throws(
    () => parseReport(`{"id":"t1","__proto__":1}`),
    /missing field|unexpected field/,
  );
});

test("oversized input is rejected before parsing", () => {
  assert.throws(() => parseReport(" ".repeat(MAX_REPORT_BYTES + 1)), /exceeds/);
  // multi-byte: few characters, too many bytes
  assert.throws(() => parseReport("é".repeat(MAX_REPORT_BYTES / 2 + 1)), /exceeds/);
});

test("malicious IDs are rejected", () => {
  const bad = [
    "",
    "../etc/passwd".replace("..", "_"),
    "-lead",
    ".hidden",
    "a b",
    "a\nb",
    "a;rm -rf",
    "<script>",
    "__proto__",
    "a".repeat(129),
    "é",
    "a\u0000b",
  ];
  for (const id of bad) {
    assert.throws(() => parse(report({ planned: [id], results: [] })), /invalid test ID/, id);
  }
  assert.throws(() => parse(report({ planned: [5], results: [] })), /id must be a string|invalid/);
  assert.throws(() => parse(report({ planned: ["t1"], results: [res("a b", "passed")] })), /invalid test ID/);
  // ID names colliding with Object.prototype members are plain data
  const ids = ["constructor", "toString", "hasOwnProperty", "a".repeat(128), "a/b:c.d_e-f"];
  const r = parse(report({ planned: ids, results: ids.map((i) => res(i, "passed")) }));
  const cmp = compareReports(r, r);
  assert.deepEqual(cmp.rows.map((x) => x.kind), ids.map(() => "passed"));
});

test("duplicate, unplanned and over-limit records are rejected; missing is allowed", () => {
  assert.throws(() => parse(report({ planned: ["t1", "t1"] })), /duplicate planned/);
  assert.throws(
    () => parse(report({ results: [res("t1", "passed"), res("t1", "failed")] })),
    /duplicate result/,
  );
  assert.throws(() => parse(report({ results: [res("zz", "passed")] })), /unplanned/);
  const many = Array.from({ length: 2001 }, (_, i) => `t${i}`);
  assert.throws(() => parse(report({ planned: many, results: [] })), /more than 2000/);
  const max = many.slice(0, 2000);
  assert.equal(parse(report({ planned: max, results: [] })).planned.length, 2000);
  assert.equal(parse(report({ planned: ["t1", "t2"], results: [] })).results.length, 0);
});

test("all five kinds are produced, in candidate order", () => {
  const planned = ["new", "old", "fix", "ok", "skip"];
  const base = parse(
    report({
      planned,
      results: [res("new", "passed"), res("old", "failed"), res("fix", "failed"), res("ok", "passed"), res("skip", "passed")],
    }),
  );
  const cand = parse(
    report({
      commit: C2,
      planned: [...planned].reverse(),
      results: [res("new", "failed"), res("old", "failed"), res("fix", "passed"), res("ok", "passed"), res("skip", "skipped")],
    }),
  );
  const out = compareReports(base, cand);
  assert.equal(out.comparable, true);
  assert.equal(out.reason, null);
  assert.deepEqual(out.rows.map((r) => r.id), ["skip", "ok", "fix", "old", "new"]);
  const kinds = Object.fromEntries(out.rows.map((r) => [r.id, r.kind]));
  assert.deepEqual(kinds, {
    new: "new-failure",
    old: "existing-failure",
    fix: "fixed",
    ok: "passed",
    skip: "unverified",
  });
  const skip = out.rows.find((r) => r.id === "skip");
  assert.equal(skip.base, "passed");
  assert.equal(skip.candidate, "skipped");
});

test("skipped or missing on either side is unverified", () => {
  const planned = ["a", "b", "c", "d"];
  const base = parse(report({ planned, results: [res("a", "skipped"), res("b", "failed"), res("c", "passed")] }));
  const cand = parse(report({ planned, results: [res("a", "failed"), res("b", "skipped"), res("d", "failed")] }));
  const out = compareReports(base, cand);
  assert.deepEqual(out.rows.map((r) => r.kind), ["unverified", "unverified", "unverified", "unverified"]);
  assert.deepEqual(out.rows.map((r) => [r.base, r.candidate]), [
    ["skipped", "failed"],
    ["failed", "skipped"],
    ["passed", "missing"],
    ["missing", "failed"],
  ]);
});

test("false green: all recorded pass but planned test missing is not green", () => {
  const planned = ["a", "b", "c"];
  const base = parse(report({ planned, results: planned.map((i) => res(i, "passed")) }));
  const cand = parse(report({ planned, results: [res("a", "passed"), res("b", "passed")] }));
  const out = compareReports(base, cand);
  assert.equal(out.comparable, true);
  assert.deepEqual(out.rows.map((r) => r.kind), ["passed", "passed", "unverified"]);
  assert.equal(out.rows[2].candidate, "missing");
});

test("incompatible toolchain yields no rows", () => {
  const a = parse(report());
  const b = parse(report({ toolchain: "node-22.1.0/linux-x64" }));
  const out = compareReports(a, b);
  assert.equal(out.comparable, false);
  assert.match(out.reason, /Toolchain differs/);
  assert.deepEqual(out.rows, []);
});

test("different planned sets yield no rows; reordering alone is comparable", () => {
  const a = parse(report({ planned: ["a", "b"], results: [res("a", "passed")] }));
  const sub = parse(report({ planned: ["a"], results: [res("a", "passed")] }));
  const other = parse(report({ planned: ["a", "c"], results: [res("a", "passed")] }));
  for (const c of [sub, other]) {
    const out = compareReports(a, c);
    assert.equal(out.comparable, false);
    assert.match(out.reason, /Planned test sets differ/);
    assert.deepEqual(out.rows, []);
  }
  const re = parse(report({ planned: ["b", "a"], results: [res("a", "passed")] }));
  const ok = compareReports(a, re);
  assert.equal(ok.comparable, true);
  assert.deepEqual(ok.rows.map((r) => r.id), ["b", "a"]);
});

test("compareReports rejects invalid in-memory input", () => {
  const good = parse(report());
  assert.throws(() => compareReports({ ...good, planned: ["x y"] }, good), /invalid test ID/);
  assert.throws(() => compareReports(good, null), /JSON object/);
});
