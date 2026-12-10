# Can mergeclause-core run in a browser?

No. Importing the package pulls Node built-ins into the module graph, so a browser cannot evaluate it. The dependencies are pure JavaScript. There is no native addon.

Measured on 2026-12-10 with esbuild 0.28.2, bundling `packages/core/src/index.ts` from this checkout.

## What fails

`esbuild --bundle --platform=browser --format=esm` exits 1. It reported 19 unresolved imports. The first ones are `node:module` and `node:path` in `packages/core/src/parsers/pdf-parser.ts`, `node:fs/promises` in `packages/core/src/ooxml/docx-file.ts`, and `node:fs/promises` in `packages/core/src/merge/three-way.ts`.

Those imports are at the top of the files. The package entry re-exports the file APIs (`semanticDiffFiles`, `mergeFiles`, `lintFile`, `blameFile`, `licenseStatus`) and the in-memory APIs from the same modules. A browser that imports `mergeclause-core` evaluates the Node imports even if the page only calls `parseDocxBuffer`.

Node built-ins imported from `packages/core/src`:

| Module | Built-ins |
| --- | --- |
| `license.ts` | `node:crypto`, `node:fs/promises`, `node:os`, `node:path` |
| `repo/history.ts` | `node:fs/promises`, `node:path` |
| `repo/store.ts` | `node:crypto`, `node:fs/promises`, `node:path` |
| `diff/lint.ts` | `node:fs/promises` |
| `parsers/parse.ts` | `node:path` |
| `parsers/pdf-parser.ts` | `node:fs/promises`, `node:module`, `node:path`, `node:url` |
| `merge/comments.ts` | `node:crypto` |
| `merge/three-way.ts` | `node:fs/promises`, `node:path` |
| `ooxml/docx-file.ts` | `node:fs/promises` |

`DocxFile.fromBuffer` itself only uses JSZip. `parseDocxBuffer`, `semanticDiff` on two document trees, `mergeDocuments`, `lintDocument`, and `parsePlaybook` do not need a filesystem once the bytes and the YAML are in memory. They are not reachable from a browser entry today, because they live in files that also import `node:fs`.

The PDF parser loads `pdfjs-dist/legacy/build/pdf.mjs` and resolves the worker and `standard_fonts/` with `createRequire`. That is the Node build of pdf.js. A page would use `pdfjs-dist/build/pdf.mjs` and a worker URL instead.

## Bundle size

The Node bundle includes pdf.js. The worker file is not inside the bundle. `pdf-parser.ts` loads it at runtime with `require.resolve`.

| Artifact | Raw | gzip |
| --- | --- | --- |
| Entry bundle, unminified | 1,765,498 | 338,912 |
| Entry bundle, minified | 801,701 | 241,197 |
| Same bundle, minified, `pdfjs-dist` external | 426,474 | 127,936 |
| `pdfjs-dist` legacy `pdf.worker.mjs` (loaded beside the Node bundle) | 2,346,450 | 509,622 |
| `pdfjs-dist` legacy `standard_fonts/` | 780,306 | |
| Browser `pdf.mjs` | 658,371 | 132,948 |
| Browser `pdf.worker.min.mjs` | 1,375,838 | 402,193 |

Of the unminified entry bundle, 790,579 bytes are `pdfjs-dist`. The rest of the weight is `yaml`, `zod`, `jszip`, `fast-xml-parser`, `diff-match-patch`, and about 122,328 bytes of `packages/core/src`.

A docx-only page, after a browser entry that does not import the PDF parser or the repository store, is on the order of the 128KB gzip figure. A page that also diffs PDFs adds the browser pdf.js build and its worker, about 133KB plus 402KB gzip, and does not use the legacy Node loader.

## What a zero-install page would take

A static page, not a flag on the current package.

1. A browser entry that imports only the in-memory functions, from modules that do not import `node:fs`, `node:path`, `node:os`, `node:module`, or `node:crypto` at the top. The file-path wrappers stay in the Node entry.
2. Replace `createHash` in comment ids with Web Crypto, or keep that call in the Node-only comment writer.
3. An `<input type="file">` that passes `ArrayBuffer`s into `parseDocxBuffer`. The page prints the semantic diff and offers the merged `.docx` as a download. No server.
4. PDF is a second step: the browser build of pdf.js, a worker URL, and no `standard_fonts` directory read. Skip it for a docx-only demo.
5. Clause history stays out. `.mergeclause` is a directory on disk. IndexedDB would be a separate store.
6. Ship the page as static files. The minified docx engine is small enough to vendor. Do not load the Node bundle in the page and shim `fs`. The shim would not implement the path APIs the file wrappers call, and it would still download pdf.js.

No npm install is required for a visitor once that page exists. Building the page still needs a bundle step in this repository.
