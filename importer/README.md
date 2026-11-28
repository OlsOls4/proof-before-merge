# Public run importer (experimental, local source only)

Experimental. Not published, not tagged, not hosted, and not part of the stable `judge-v0.3.0` install, which is unchanged. It exists only in this source checkout.

A static page that reads two attempts of one public GitHub Actions run in your own browser and saves a local bundle. You then choose that file in Proof Before Merge's **Inspect a GitHub Actions rerun**. Crew itself is unchanged and still makes no external requests.

## Run it locally

```sh
npm run build:importer   # node tools/build-importer.mjs: byte-identical copies into importer/core/
npm run test:importer    # mocked core tests; no network
```

`node tools/build-importer.mjs --check` re-verifies the copies by SHA-256. This checkout includes no server. Serve the `importer/` folder from `127.0.0.1` with a static server you already trust. It must send the headers in `_headers` and serve `.mjs` as `text/javascript`. Browsers do not load module scripts from `file://`.

## What it does

1. Paste `https://github.com/OWNER/REPO/actions/runs/ID`. Pasting only parses; nothing is fetched.
2. Click **Read from api.github.com**. It reads the run, then its latest attempt and the one before it (typically 5 requests, at most 23), one at a time.
3. Verified failed-to-passed jobs are listed. Choose one, then **Prepare file** and **Save file**. A file is offered only after the existing validator accepts it.
4. To compare other attempts, change the numbers and click **Read these attempts**. Only the current comparison is kept in memory.
5. **Download run audit** needs no chosen job. It saves both attempts (no `jobName`) for the inspector's "What actually ran?" audit, and only after the shared envelope validator accepts them: same repository, workflow, run and commit, complete job pages, a later completed attempt, at most 2,000 records per attempt. Otherwise nothing is offered. It does not replace the verified job file, and it is not a completeness or merge result.

## Limits and guarantees

- Requests: `GET` only, fixed `https://api.github.com` paths for the pasted run, no cookies, no token, no custom headers beyond `Accept`, no redirects. A `GET` with only `Accept` sends no preflight.
- Any edit, new read or failed request discards the current result.
- Nothing is stored. No analytics, no server, no dependencies.
- Page data is written with `textContent`. Control and bidi characters in job names are shown as escapes; the saved file keeps the exact name.
- The anonymous GitHub limit is 60 requests per hour per IP address, shared with the CLI.
- Output is unauthenticated public data. It is not proof of origin and not merge approval.

## Headers and CSP

`_headers` holds the response headers (including `connect-src https://api.github.com`). The page also carries a `<meta>` CSP as a second layer; meta cannot express `frame-ancestors`. A real host must serve `_headers`; GitHub Pages cannot.

## Source

`importer/core/` is generated from `tools/capture-core.mjs` and `tools/verify-github-attempt.mjs` (its single-job check is unchanged; it also exports the shared envelope check). The CLI uses the same core.
