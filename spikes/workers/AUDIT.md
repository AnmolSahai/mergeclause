# Dependency audit

Scanned from the workspace install on 2026-12-09. Runtime imports below are what each package's own files reference. "On the engine path" means the import is reached by diff, merge, lint, or blame, not by an unused CLI inside the dependency.

## mergeclause-core source (`packages/core/src`)

| Built-in | Where | Workers with `nodejs_compat` |
| --- | --- | --- |
| `node:fs/promises` | `docx-file.ts` (`readFile`/`writeFile` for paths), `three-way.ts` (`mergeFiles` writes the docx), `lint.ts` (`loadPlaybook`), `pdf-parser.ts` (`parsePdf`), `history.ts`, `store.ts` | The module loads. It is a virtual filesystem: `/bundle` read-only, `/tmp` per request, `/dev/*`. No host paths, no durable repo, no `fs.watch`. Path APIs are unusable for a hosted product. Buffer APIs do not call it. |
| `node:module` `createRequire` | `pdf-parser.ts`, top level | Partially supported. `createRequire()` returns a function with no `.resolve`. Calling it aborts the isolate. See `shims/node-module.ts`. |
| `node:path` | `parse.ts`, `pdf-parser.ts`, `three-way.ts`, `history.ts`, `store.ts` | Supported. |
| `node:url` `pathToFileURL` | `pdf-parser.ts` | Supported. The file URL it builds is not a module workerd can `import()`. |
| `node:crypto` `createHash` | `comments.ts` (comment durable id), `store.ts` (object hash) | Supported. Case 09 merge matched Node, so the sha256 path matched. |
| `Buffer` | `history.ts` (`Buffer.from` for blob base64) | Supported. Not on the diff/merge request path. |

No imports of `child_process`, `worker_threads`, `zlib`, `vm`, `net`, `http`, or `canvas` in core source.

## Core runtime dependencies

| Package | Version | Node built-ins in the package | On the engine path |
| --- | --- | --- | --- |
| `diff-match-patch` | 1.0.5 | none | text diff. Pure JS. |
| `fast-xml-parser` | 4.5.7 | `fs`, `path`, `http`, `stream`, `util` in `src/cli/` only. `strnum` 1.1.2 has none | `XMLParser` does not import the CLI. |
| `jszip` | 3.10.2 | `stream` via `readable-stream` 2.3.8 (`events`, `stream`, `string_decoder`, `util`, `buffer`). Compression is `pako` 1.0.11, pure JS, not `node:zlib` | docx read and write. |
| `yaml` | 2.9.1 | none | playbook parse. |
| `zod` | 3.25.76 | none | schemas. |
| `pdfjs-dist` | 4.10.38 legacy `pdf.mjs` + `pdf.worker.mjs` | `fs` (standard fonts and node fetch), `module` (`createRequire` for optional `@napi-rs/canvas`), `url`. `getBuiltInNodeModule('worker_threads')` only if `MessageChannel` is missing | text extraction. |

PDF specifics for 4.10.38:

- Text comes from `getTextContent`, not a canvas render.
- No separate `.wasm` file. OpenJPEG (JPEG2000) is an embedded `WebAssembly.Module` inside `pdf.worker.mjs` (around the `./external/openjpeg/openjpeg.js` section). Case 02 did not instantiate it. `typeof WebAssembly` in workerd is `"object"`.
- Optional native `@napi-rs/canvas` 0.1.100 is installed. workerd logs `Cannot load "@napi-rs/canvas"` and then `Cannot polyfill DOMMatrix / ImageData / Path2D`. Those globals are `undefined`, as are `OffscreenCanvas` and `Worker`. Case 02 still matched the CLI.
- The PDF worker is not `worker_threads`. On Node, pdf.js disables the web worker and dynamic-imports `pdf.worker.mjs`. That import is what shim 2 replaces.
- Standard fonts on disk: 804 KB of `.pfb` and Liberation `.ttf`. Case 02 (WinAnsi Helvetica plus a ToUnicode cmap) did not read them. A PDF that does will call `fs.readFile` on the path the shim returns, which is empty.

## mergeclause-mcp

`packages/mcp/src` imports no Node built-ins. It imports `@modelcontextprotocol/sdk` 1.32.2 and `zod` 3.25.76.

`serveStdio` uses `StdioServerTransport` (`node:process` stdin/stdout). That cannot be the remote endpoint.

`server/webStandardStreamableHttp.js` is Web `Request`/`Response` only. Its own comment says it targets Cloudflare Workers. The spike served it. `StreamableHTTPServerTransport` wraps that class with `@hono/node-server` and is the Node HTTP adapter. `SSEServerTransport` imports `node:tls` `TLSSocket`, `node:crypto`, and `node:url`, and is deprecated by the SDK.

SDK dependencies that are not on the `createServer` + web-transport import path: `express`, `express-rate-limit`, `cors`, `@hono/node-server`, `cross-spawn` (`child_process`, used by the client stdio transport). Importing those entry points would pull non-functional stubs.

The five tools take filesystem paths and call `semanticDiffFiles`, `mergeFiles`, `lintFile`, and `blameFile`. On the worker, `doc_semantic_diff` returned `no such file or directory, readAll '/bundle/...'`.

## CLI (`packages/cli/src`)

| Built-in | Use |
| --- | --- |
| `node:fs` `realpathSync` | direct-invocation check against `import.meta.url` |
| `node:url` | same check |
| `process.stdout` / `stderr` / `cwd` / `argv` / `exitCode` | the CLI shell |

`commander` 12.1.0 imports `node:child_process`, `node:fs`, `node:path`, `node:events`, and `node:process`. `child_process.spawn` runs only for executable subcommands. This CLI does not register any. Diff, merge, lint, and blame do not spawn.

`node:child_process` and `node:worker_threads` are non-functional stubs once `nodejs_compat` is on (enabled for this date by default; the stub dates on the Node compatibility page are 2026-03-17). Importing them succeeds. Calling them does not.

LibreOffice is `scripts/word-gate.ts` (`execFileSync` / `spawnSync`), not the CLI and not the engine.
