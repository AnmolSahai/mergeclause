# Hosted mergeclause on Cloudflare

Verdict: the diff and merge engine runs on the Workers runtime. Case 02 (docx vs pdf) and case 09 (docx diff and three-way merge) matched Node. A hosted product still needs a storage API in place of filesystem paths, and the MCP tools need the same change. Containers are for LibreOffice validation only.

Measured on wrangler 4.172.1, local workerd, compatibility date 2026-12-09, `nodejs_compat`. Host Node is v22.23.5. workerd reports `process.versions.node` 24.22.2. In-worker times are medians of 3 samples after one warmup (`performance.now()`, whole milliseconds). `process.cpuUsage()` throws `The process.cpuUsage method is not implemented`. `process.memoryUsage()` returns zeros, so peak memory and billed CPU were not available.

| Op | Worker wall | Node wall, same host | Output |
| --- | --- | --- | --- |
| Case 02 semantic diff | 3 ms | 5.239 ms | CLI stdout byte-identical, 481 bytes |
| Case 09 base→left diff | 29 ms | 41.608 ms | CLI stdout byte-identical, 1,093 bytes |
| Case 09 merge | 82 ms | 143.667 ms | 128,434 bytes, identical to `mergeDocuments` at `2026-01-15T00:00:00.000Z`; 1 conflict, conflicts JSON equal |

The CLI merge file was 128,440 bytes. It stamps the clock into `w:date` and `w16cex:dateUtc` and has no date flag. After those attributes are blanked, every zip part matches.

Bundle (`wrangler deploy --dry-run`, not uploaded): 3,800,086 bytes, gzip 799,596. The limits page fetched 2026-12-09 says 64 MiB uncompressed and no compressed cap. 799,596 is also under a 10 MiB gzip figure. The MCP proof bundle, without `pdf.worker.mjs`, is 2,254,476 bytes, gzip 445,945.

## Architecture

One Worker. `POST /diff` and `POST /merge` take multipart bytes and call `parseDocxBuffer`, `parsePdfBytes`, `semanticDiff`, and `mergeDocuments`. R2 holds document blobs and the content-addressed history that `.mergeclause/objects` stores today. D1 holds accounts, matters, and keys. One Durable Object per matter serializes merges. Remote MCP uses the SDK's `WebStandardStreamableHTTPServerTransport` with the session kept on that Durable Object (or `McpAgent`). A module-level server rejected a second `initialize` with `Server already initialized`. Containers only if a matter must be opened in LibreOffice; `scripts/word-gate.ts` is the only caller, and the engine never spawns it.

## Engine changes

Two shims, both outside the packages:

1. `shims/node-module.ts`, aliased to `node:module`. workerd's `createRequire()` has no `.resolve`. `pdf-parser.ts` calls it at import, and the isolate died with `require2.resolve is not a function` before any request.
2. A static import of `pdf.worker.mjs` assigned to `globalThis.pdfjsWorker`. Otherwise the fake worker does `import("file:///tmp/...")` and workerd returns `Module not found`.

Case 02 then matched. This PDF did not read the 804 KB standard-font pack. `DOMMatrix`, `ImageData`, `Path2D`, `OffscreenCanvas`, and `Worker` are undefined. `@napi-rs/canvas` fails to load; pdf.js warns and continues. OpenJPEG wasm is embedded in `pdf.worker.mjs` and was not instantiated for this text file. `WebAssembly` is present.

`node:fs` is a virtual filesystem (`/bundle` read-only, `/tmp` per request). The path tools confirm it: `doc_semantic_diff` returned `no such file or directory, readAll '/bundle/torture-tests/09-real-world-msa/base.docx'`. `node:crypto` sha256 matched Node on the merge. `node:child_process` and `node:worker_threads` are non-functional stubs. Commander imports `child_process` for executable subcommands this CLI does not register. pdf.js mentions `worker_threads` only as a `MessageChannel` fallback; `MessageChannel` exists here.

Buffer entry points already cover parse, semantic diff, and merge. History, blame, and `lintFile`/`loadPlaybook` still read a directory. MCP tool schemas are paths.

## Effort (estimates)

Lazy PDF init in the engine, 1–2 days. The HTTP API in this spike, 1–2 days. R2 object store in place of `repo/store.ts`, 3–5 days. D1 accounts, 2–3 days. Durable Object per matter, 1–2 days. Remote MCP (transport, byte or R2 arguments, session object), 2–4 days. LibreOffice container, 3–5 days, only if Word open-checks are required.

## Limits and data

Paid CPU default is 30 seconds, up to 5 minutes. Free is 10 ms. Case 09's 82 ms wall is above that free budget if CPU tracks wall. Memory limit is 128 MB per isolate; this run did not measure it. Request bodies are 100 MB on Free and Pro zones. The deployment startup check (1 second) was not run, because nothing was deployed.

R2, D1, and Durable Objects can be pinned at create time to `eu`, `us`, or `fedramp`. The pin cannot be changed later. Location hints are not a guarantee. R2 and D1 encrypt with AES-256-GCM; Durable Objects use AES-256 at rest. Keys are Cloudflare-managed. A Durable Object id is logged outside the jurisdiction for billing. Retention is an application policy: delete R2 objects and D1 rows explicitly. Do not log document bodies (Workers logs cap at 256 KB per request).

## Open questions

Whether customer PDFs that are scanned or JPEG2000 still extract text once OpenJPEG runs and standard fonts are missing. Whether EU (or FedRAMP) must cover the Durable Object as well as R2 and D1. Whether remote MCP is OAuth or an API key. Whether any customer requires a Word or LibreOffice open-check.
