// DEMO FIXTURE ONLY. Synthetic data for Proof Before Merge. It does not
// describe any real repository, commit, test run, or CI result.

const toolchain = "demo-node-22.11.0-linux-x64";
const planned = [
  "demo/auth.accepts-valid-user",
  "demo/auth.rejects-bad-password",
  "demo/cart.totals-include-tax",
  "demo/export.writes-csv-header",
];

export const demoBase = JSON.stringify(
  {
    schemaVersion: 1,
    commit: "1111111111111111111111111111111111111111",
    toolchain,
    planned,
    results: [
      { id: "demo/auth.accepts-valid-user", status: "passed" },
      { id: "demo/auth.rejects-bad-password", status: "failed" },
      { id: "demo/cart.totals-include-tax", status: "passed" },
      { id: "demo/export.writes-csv-header", status: "passed" },
    ],
  },
  null,
  2,
);

// Every reported check passes, but "demo/export.writes-csv-header" is planned
// and has no result. One earlier failure ("demo/auth.rejects-bad-password")
// now passes.
export const demoCandidate = JSON.stringify(
  {
    schemaVersion: 1,
    commit: "2222222222222222222222222222222222222222",
    toolchain,
    planned,
    results: [
      { id: "demo/auth.accepts-valid-user", status: "passed" },
      { id: "demo/auth.rejects-bad-password", status: "passed" },
      { id: "demo/cart.totals-include-tax", status: "passed" },
    ],
  },
  null,
  2,
);
