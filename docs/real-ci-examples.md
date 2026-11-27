# What a green result doesn't prove

## Some jobs may never have run

A successful [VS Code Code OSS workflow](https://github.com/microsoft/vscode/actions/runs/46012502875) on commit `21422e71e5dfef4e1ad86f0950522127f28eba02` reported 19 successful and 27 skipped jobs in attempt 1. For example, [Windows / Electron (extension host)](https://github.com/microsoft/vscode/actions/runs/46012502875/job/140551624631) was skipped. That is not a VS Code failure. It shows why Proof Before Merge asks for a separate expected-check plan: an intentional skip and a gap in what your team expected can have the same green badge.

## Same commit does not mean same rerun

Two scheduled runs of the actions/checkout CodeQL workflow, [November 15](https://github.com/actions/checkout/actions/runs/43699735765) and [November 22](https://github.com/actions/checkout/actions/runs/45008024904), both used commit `f548e57e544e1ff5a4c46bf1e1b8685f8e4a348a` and reported a passing `Analyze (javascript)` job. Each was attempt 1 under a different run ID. The second run is not a rerun of the first.

The GitHub rerun inspector uses [attempt-specific job results](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt), requires the same repository, workflow, run ID and commit, and verifies that the targeted job was actually executed in the later attempt. Old results carried forward do not repair a gap. The bundled controlled lab uses real local test processes, not hosted GitHub reruns.

## A genuine later attempt

[Node.js run 45976976556](https://github.com/nodejs/node/actions/runs/45976976556) returned zero jobs in the attempt 1 Jobs API response. The attempt 2 response reported a new passing coverage-linux job, 140432199240. Try this captured record in the app; it is distinct from the controlled local lab.
