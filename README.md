# Proof Before Merge

A Kiro Crew app for release engineers and maintainers. A greener CI badge does not mean the candidate verified as much. Compare a baseline and candidate, see missing or skipped checks alongside actual failures, see exactly which checks were added or removed, and stage one investigation in Crew without sending it automatically. Close the loop by importing a targeted rerun for the same candidate without rewriting the original evidence.

## Try it in Crew

Requires Kiro Crew 0.13.1 or later. The built UI is included; no dependency install or account key is required to compare reports locally.

Install the [tested Kiroween build](https://github.com/OlsOls4/proof-before-merge/tree/judge-v0.3.0) directly from GitHub (verified with Crew 0.13.1):

```sh
kirocrew app install https://github.com/OlsOls4/proof-before-merge.git --ref judge-v0.3.0
```

1. Run the command above. For a local checkout, use `kirocrew app install /absolute/path/to/proof-before-merge` instead.
2. In the Crew dashboard's Apps Library, enable **Proof Before Merge** and trust only this app when prompted.
3. Start with the clearly labeled synthetic example. The candidate repairs one old failure and every returned check passes, but one planned check has no result.
4. Or select two local JSON evidence files. Inspect the first actionable check, reveal all results if needed, and review the exact text before choosing **Open draft in chat**. Crew opens a new incognito draft. You decide whether to send it. Import a matching targeted rerun to record its reported outcome. The original check remains visible in the first-run results.

For a quick walkthrough, open the missing check's **Open draft in chat** without sending it. Return to the app, expand **Inspect a GitHub Actions rerun**, then click **Check public Node.js example**. The missing-check scenario is synthetic; the Node.js result is recorded public GitHub data replayed locally.

[Official Crew App Kit](https://github.com/kirodotdev/KiroCrew/blob/v0.13.1/docs/app-kit/getting-started.md)

## Evidence format

Use version 1 with one valid 40- or 64-character lowercase Git commit, a declared portable toolchain fingerprint, 1–2,000 stable planned check IDs, and observed results:

```json
{
  "schemaVersion": 1,
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "toolchain": "linux-x64+node24.22.1+runner-v1",
  "planned": ["unit", "browser"],
  "results": [{ "id": "unit", "status": "passed" }]
}
```

Missing results are not passes. Skips are unverified. Different planned sets, mismatched fingerprints, and unknown environments produce no comparison verdict. Use IDs that refer to stable test definitions; equal IDs and declared environments are not attestations. Treat repeated failures as repeated observations, not established causality.

To adapt a Boot the Attic offline gate report, run the local converter. Specify a fingerprint based on known runner, runtime and environment information rather than guessing:

```sh
node tools/normalize-boot-report.mjs report.json --toolchain linux-x64+node24.22.1+runner-v1 > evidence.json
```

The converter drops raw logs, commands and local paths. If the aggregate verdict cannot be represented faithfully, it refuses conversion. The app has no backend, cron, report uploads or automatic model calls. Choosing to open a draft transfers only its previewed fields to your Crew workspace.

## Inspect a real GitHub Actions rerun

In Crew, open **Inspect a GitHub Actions rerun** and click **Check public Node.js example**. The [public Node.js workflow](https://github.com/nodejs/node/actions/runs/45976976556) returned no jobs for attempt 1; [coverage-linux](https://github.com/nodejs/node/actions/runs/45976976556/job/140432199240) reported a pass in attempt 2 of the same run. The app checks the compact [recorded example](tools/fixtures/nodejs-coverage-attempt.json) locally.

For your own runs, supply a local JSON bundle in the same shape: `prior` and `later` from the [attempt metadata endpoint](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run-attempt), all `priorJobs` and `laterJobs` pages from the [attempt jobs endpoint](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt), and the exact `jobName`. The inspector requires the same repository, workflow, run and commit, a later completed attempt, and a new executed job from that attempt. It rejects unrelated runs and carried-forward results. No live requests, token, or repo permission is needed by the app. Local exports are not signed, and the inspector does not automatically rewrite any imported check result.

## Targeted rerun receipt

After rerunning a selected check yourself, import a receipt like this. The
candidate commit, declared toolchain, and check must match. A report showing a
pass resolves only that check in the follow-up list, not the original report or
the merge decision. A failure, skip or missing result does not clear a check.

```json
{
  "schemaVersion": 1,
  "kind": "targeted-rerun",
  "candidateCommit": "0123456789abcdef0123456789abcdef01234567",
  "toolchain": "linux-x64+node24.22.1+runner-v1",
  "results": [{ "id": "browser", "status": "passed" }]
}
```

Different declared plans show the exact added and removed IDs, not an
overall verdict. Imported receipts are self-reported, not proof from GitHub
that a workflow reran. Try the clearly labeled sample receipt without an
account key, or generate actual local reports with the lab below.

## Bring GitHub check evidence

[Two public examples](docs/real-ci-examples.md) show why a green run is not proof
that every job ran, and why a later success on the same commit is not necessarily
a rerun.

Keep a small expected-check plan in a trusted location. Use the same plan for
both runs; do not generate it from the checks the candidate happened to return.
The fingerprint is your declaration, not proof of matching machines.

```json
{
  "schemaVersion": 1,
  "toolchain": "linux-x64+node24.22.1+runner-v1",
  "checks": [
    { "id": "unit", "name": "Unit tests", "appId": 123 },
    { "id": "browser", "name": "Browser tests", "appId": 123 }
  ]
}
```

All checks in a plan must come from the same GitHub App. Use its numeric ID and exact check names. Use the [check-suite endpoint](https://docs.github.com/en/rest/checks/runs#list-check-runs-in-a-check-suite)
so separate workflow attempts do not silently turn into one report. Fetch all
pages of one suite per revision with your own GitHub access, then normalize
locally. The Crew app does not need your GitHub credentials.

```sh
gh api 'repos/OWNER/REPO/check-suites/SUITE_ID' > suite.json
gh api --paginate --slurp 'repos/OWNER/REPO/check-suites/SUITE_ID/check-runs?filter=all&per_page=100' > checks.json
node tools/normalize-github-checks.mjs plan.json FULL_COMMIT_SHA suite.json checks.json > evidence.json
```

The converter refuses stale revisions, mixed suites or apps, incomplete pagination
and ambiguous repeated checks. The normalized fingerprint binds the declared
toolchain to the check names, app, and stable IDs. Unrelated runs may be present, but their notes, logs, URLs and
details are not carried forward. Check selection by app ID is not a signature;
the JSON remains a local declaration.

## Reproduce the controlled evidence lab

Use two clean, reviewed checkouts of this repository and run from a POSIX shell
(or with PowerShell 7.4+ for UTF-8 native output). The test processes are real;
the omitted check is deliberate, not a production incident.

```sh
node tools/run-evidence-lab.mjs baseline /path/to/base > baseline.json
node tools/run-evidence-lab.mjs candidate-omit /path/to/candidate > candidate.json
node tools/run-evidence-lab.mjs rerun /path/to/candidate > targeted-rerun.json
```

## Develop

Node 24 and TypeScript 5.8.3. Install the pinned dev dependency with `npm install --ignore-scripts`, then run `npm run build` and `npm test`. The browser uses the React and SDK supplied by Crew's host. The included fixture is synthetic and is not a real repository's CI record.

Built during Kiroween 2026 with Kiro CLI workers for the comparison engine, Crew page, app packaging and report adapter. Three scoped Kiro CLI workers implemented the v0.2 plan drift engine, targeted rerun validator and native Crew interface in parallel using the evidence-repair spec. See the [MIT license](LICENSE).

A fourth Kiro CLI worker implemented the offline GitHub Actions attempt validator and its negative cases; it was exercised against real public attempt metadata before the inspector was integrated.
