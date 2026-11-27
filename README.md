# Proof Before Merge

A Kiro Crew app for release engineers and maintainers. A greener CI badge does not mean the candidate verified as much. Compare a baseline and candidate, see missing or skipped checks alongside actual failures, and stage one investigation in Crew without sending it automatically.

## Try it in Crew

Requires Kiro Crew 0.13.1 or later. The built UI is included; no dependency install or account key is required to compare reports locally.

1. Clone this repository and run `kirocrew app install /absolute/path/to/proof-before-merge`.
2. In the Crew dashboard's Apps Library, enable **Proof Before Merge** and trust only this app when prompted.
3. Start with the clearly labeled synthetic example. The candidate repairs one old failure and every returned check passes, but one planned check has no result.
4. Or select two local JSON evidence files. Inspect the first actionable check, reveal all results if needed, and review the exact text before choosing **Open draft in chat**. Crew opens a new incognito draft. You decide whether to send it.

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

## Develop

Node 24 and TypeScript 5.8.3. Install the pinned dev dependency with `npm install --ignore-scripts`, then run `npm test` and `npm run build`. The browser uses the React and SDK supplied by Crew's host. The included fixture is synthetic and is not a real repository's CI record.

Built during Kiroween 2026 with Kiro CLI workers for the comparison engine, Crew page, app packaging and report adapter. See the [MIT license](LICENSE).
