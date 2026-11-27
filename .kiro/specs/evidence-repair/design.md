# Evidence repair design

A report is a declared plan plus observed results. An observation never
expands the plan. Drift lists the exact added and removed check IDs and
each side's own observation; it cannot produce a comparison verdict.

For comparable reports, the investigation boundary is one selected check.
The Crew SDK receives only the previewed draft, with automatic sending
disabled. The app never dispatches jobs or opens external destinations.

A targeted rerun is a third piece of evidence, not an edit to the original
run. It binds to the exact candidate Git revision and declared toolchain.
A passing rerun resolves only its own eligible check for this investigation.
The report remains self-reported, not a signature or release decision.

The desktop/mobile Crew browser test verifies untrusted local input,
stale revision rejection, original evidence retention and no message
request. The deterministic evidence lab runs fixed local suites and
deliberately omits one, visibly labeled as a controlled demonstration.

## Provider-specific follow-up

The local receipt does not attest a hosted rerun. A GitHub importer must pin repository ID, workflow ID, run ID and commit; require a later attempt with the targeted job actually executed; and decline carried-forward job results. Treat the two public CodeQL runs in docs/real-ci-examples.md as a required negative fixture, even though head SHA, workflow and job name match. Do not accept arbitrary JSON as provider-attested proof.
