# Proof Before Merge

A Kiro Crew app for release engineers and maintainers. A greener CI badge does not mean the candidate verified as much. Compare a baseline and candidate, see missing or skipped checks alongside actual failures, see exactly which checks were added or removed, and stage one investigation in Crew without sending it automatically. Close the loop by importing a targeted rerun for the same candidate without rewriting the original evidence.

## Quickstart: install and replay

Requires Kiro Crew 0.13.1 or later. Replay needs no sign-in or account key, has no merge authority, and makes no external network requests.

1. Install the public `judge-v0.4.0` ref:

   ```sh
   kirocrew app install https://github.com/OlsOls4/proof-before-merge.git --ref judge-v0.4.0
   ```

2. In the Crew dashboard's Apps Library, enable **Proof Before Merge** and trust only this app when prompted.
3. Open the app and choose **Replay a real rerun**.

Payoff: in under a minute you can see, offline, why two green jobs in one workflow run are not two reruns. The replay shows one job that executed again and one result carried forward from before the rerun. Details and the recorded evidence follow.

## Real rerun story: one run, two green jobs, one rerun

Recorded public data from the [VS Code workflow run 46116479043](https://github.com/microsoft/vscode/actions/runs/46116479043). In attempt 2, both jobs below are recorded as success under new job IDs, but only one was executed again.

| Job | Attempt 1 | Attempt 2 record | Recorded times (UTC) | Validator |
| --- | --- | --- | --- | --- |
| Linux / Remote (integration) | [140891462845](https://github.com/microsoft/vscode/actions/runs/46116479043/job/140891462845), failure | [140895510176](https://github.com/microsoft/vscode/actions/runs/46116479043/job/140895510176), success | 2026-11-28 06:42:19 to 06:46:42 | Accepted as a rerun |
| Detect Changes | [140891363135](https://github.com/microsoft/vscode/actions/runs/46116479043/job/140891363135), success | [140895510363](https://github.com/microsoft/vscode/actions/runs/46116479043/job/140895510363), success | 2026-11-28 06:24:51 to 06:25:12 | Rejected: later job started before later attempt |

Attempt 2 began at 06:42:12Z. The Detect Changes record says attempt 2 but its times fall 17 minutes earlier, so it is a carried-forward result, not a rerun.

![Tested screenshot of the real rerun timeline: the earlier Detect Changes carried-forward bar ends before the Attempt 2 starts here marker at 06:42:12 UTC, and the later Linux / Remote (integration) real rerun bar starts after it.](docs/real-rerun-timeline.png)

**Included in judge-v0.4.0.** The **Replay a real rerun** button at the top of the app shows this comparison offline on one shared timeline, with an "Attempt 2 starts here" marker, two labelled bars, and the same facts as text. The steps are under "Try it in Crew" below. The page checks only the bundled records. They are not authenticated, and it does not say whether any fix is correct or approve a merge.

## Try it in Crew

After the install and enable steps in the quickstart above, work through the replay:

3. Choose **Replay a real rerun** first. Two green rows and new job IDs are not enough to show a rerun, because the Detect Changes execution predates attempt 2. The timeline sits under the two-green headline with compact UTC HH:MM:SS labels (full date and time are in the markup and for screen readers).
4. Compare the solid REAL RERUN bar, which starts after the "Attempt 2 starts here" marker, with the dashed CARRIED FORWARD bar, which ends before it. Each job's verdict and public link sit under the graph. IDs and original statuses are in a collapsed details block.
5. Optionally, open **What actually ran?** under the replay. It classifies every job record supplied for attempt 2 of the same bundled run. For run 46116479043 it is expected to show 2 executed in this attempt, 18 carried forward and 26 explicitly skipped. See "Observed job coverage" below for what each class means.
6. Optionally, try the other bundled samples under **Inspect a GitHub Actions rerun**, or the synthetic example and your own local JSON evidence files (formats below). Review the exact text before choosing **Open draft in chat**. Crew opens a new incognito draft and you decide whether to send it.

The public job links and the screenshot above are optional. Judging does not need them, and nothing is requested until you click a link. Historical GitHub Actions data can expire, so those links may stop working. The bundled offline replay still works. The recorded data is not authenticated.

Bundled samples in the app, also usable offline:

- **Replay VS Code rerun**: [`tools/fixtures/vscode-exact-rerun.json`](tools/fixtures/vscode-exact-rerun.json). Expected: accepted, with job 140895510176 as the new executed job from attempt 2. This is unmodified recorded public GitHub data.
- **Try a stale job ID**: [`tools/fixtures/vscode-stale-must-reject.json`](tools/fixtures/vscode-stale-must-reject.json). Expected: rejected, because the later job's ID is replaced with original job 140891462845. This is a synthetic negative control, not GitHub data.

Both use the same validator as uploaded bundles. The inspector checks supplied records only: no CI job runs, and no merge is approved. Do not rely on the browser importer or the GitHub Actions API for judging.

[Official Crew App Kit](https://github.com/kirodotdev/KiroCrew/blob/v0.13.1/docs/app-kit/getting-started.md)

### Legacy: judge-v0.3.0

The older [judge-v0.3.0](https://github.com/OlsOls4/proof-before-merge/tree/judge-v0.3.0) branch is a separate, legacy build. It has no replay button, VS Code samples or capture helper, only the older Node.js sample.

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

As an offline fallback, the bundled samples need no bundle: the VS Code samples in judge-v0.4.0 or a local source build, and the older Node.js sample in legacy judge-v0.3.0. The [Node.js fixture](tools/fixtures/nodejs-coverage-attempt.json) remains for tests only and is not offered in the current UI.

For your own runs, supply a local JSON bundle in the same shape: `prior` and `later` from the [attempt metadata endpoint](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run-attempt), all `priorJobs` and `laterJobs` pages from the [attempt jobs endpoint](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt), and the exact `jobName`. The inspector requires the same repository, workflow, run and commit, a later completed attempt, and a new executed job from that attempt. It rejects unrelated runs and carried-forward results. No live requests, token, or repo permission is needed by the app. Local exports are not signed, and the inspector does not automatically rewrite any imported check result.

### Observed job coverage

When a bundle's run-level envelope is accepted (the bundled replay, a bundled sample, or your own file, with or without a `jobName`), an expandable block titled **What actually ran? N of M supplied job records** classifies every later-attempt job record in that bundle, using the full `priorJobs` and `laterJobs` already supplied. N is the number of records classed as executed in this attempt and M is the number of supplied records. Expanding it shows the four counts and the job lists, and an optional **How this was classified** section holds the class definitions.

**No chosen job needed:** the audit runs on the run-level envelope alone: the same repository, workflow, run and commit, a later completed attempt that starts after the prior one, complete job pages for both attempts, and unique job IDs that belong to the run and commit. Both attempts are shown (the prior attempt's records as recorded, the later attempt's records classified). If that envelope check fails (a cross-run bundle, missing or incomplete pages, a later attempt that is not strictly later), nothing is shown: no audit and no named-job result. A bundle with no `jobName`, all skipped records, or only ambiguous names still gets an audit, because no job has to be accepted. If the bundle does name a job, that job is judged separately by the unchanged strict single-job validator and shown as a separate result. A rejected name, such as the stale VS Code sample that repeats a prior job ID, leaves the audit in place and lists that record as unknown.

Each record is first checked for exact identity: the same run, commit and later attempt number. A record that fails this is unknown. The remaining records get one of four classes:

- **Executed in this attempt**: the validator accepts that exact job name, so the record has a new job ID and started after the attempt began. It ran in this attempt. That does not mean it reran a failure.
- **Carried forward**: the name occurs once in each attempt, and the later record has the same start, completion and a known conclusion as the previous one. The previous record must start no earlier than its own attempt began, and both spans must end no later than the later attempt began (and start before it).
- **Explicitly skipped**: the record states conclusion `skipped`. This is decided before any time checks, because recorded skips can have a completion time before their start time. No execution is claimed.
- **Unknown**: everything else, including duplicate names, mismatched or missing times or conclusions, and incomplete records.

The counts describe the records supplied, not the jobs the workflow was expected to run. They are not a pass or completeness result for the whole run, and the records are not authenticated. Rows are listed by class, then name, so page order does not change the result. Coverage is limited to 2,000 job records per attempt, checked before any record is judged. The envelope is validated and indexed once, and each record is then judged from those indexes, so the work is linear in the number of records. The "executed" decision comes only from the validator's single-job check against that same prepared envelope. The shared envelope is in `tools/verify-github-attempt.mjs`, the classification in `tools/audit-github-attempt.mjs`, and both are tested by `tools/verify-github-attempt.test.mjs` and `tools/audit-github-attempt.test.mjs`.

### Capture a public run (read-only)

Optional helper, available in the current source and judge-v0.4.0 only, not in legacy judge-v0.3.0. It is not needed for judging.

`tools/capture-public-run.mjs` fetches the two attempts of a public run and prints a bundle in the shape described above. It sends unauthenticated GET requests to fixed `api.github.com` attempt and jobs paths, follows no redirects, uses no token and no dependencies, and limits time, response size and job pages. It fails closed on incomplete or inconsistent pages, duplicate job IDs, or a run/attempt mismatch, and the existing validator must accept the result. Only validator-required fields are kept; logs and raw responses are never written. Errors, rate-limit notes and next steps go to stderr; stdout carries JSON only on success.

```sh
node tools/capture-public-run.mjs https://github.com/microsoft/vscode/actions/runs/46116479043 --prior 1 --later 2 --job "Linux / Remote (integration)" > capture-vscode-46116479043.json
```

An experimental browser importer, a local static page that uses the same capture code, is in [`importer/`](importer/README.md). It is experimental and locally validated only. It is not hosted, the Crew app does not use it, and judging should not rely on it or on the GitHub Actions API. Besides the verified job file, it can **Download run audit** for the attempt pair with no job chosen, only after the same run-level envelope checks pass.

Use an output path that does not exist yet. Shell redirection creates or truncates the file before the tool runs, so an existing file is emptied even when the capture fails. On failure, delete the empty or partial file.

The tool writes compact JSON, then a newline, and refuses to print anything if those final UTF-8 bytes exceed Crew's 1,048,576-byte input limit.

Without `--job`, a single verified failed-to-pass job is selected and named on stderr. A candidate must have completed with a failure in exactly the prior attempt, with valid UTC start and completion times in order, and a start no earlier than that attempt's `run_started_at`. A failure carried forward from an earlier attempt is not a candidate. With several candidates, they are listed on stderr (ranked by name, exit code 2) and you re-run with `--job`. An explicit `--job` is checked by the validator as before. The output is public data fetched without authentication. It does not prove origin, and it does not approve a merge. Import it in the inspector like any local bundle.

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
to scope check evidence to one suite per revision so unrelated suites do not
silently merge into one report. A check suite is not an attempt boundary; the
rerun inspector above uses the attempt-specific metadata and jobs endpoints
instead. Fetch all pages of one suite per revision with your own GitHub access,
then normalize locally. The Crew app does not need your GitHub credentials.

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
