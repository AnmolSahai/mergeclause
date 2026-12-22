# Comparing contracts in a browser

The `mergeclause-core/browser` entry point in this checkout compares documents in memory. The published 0.1.0 package predates that entry. To try it before the next release, build and pack the core from the repository root and install the resulting tarball in the browser project.

```sh
pnpm install --frozen-lockfile
pnpm --filter mergeclause-core build
pnpm --filter mergeclause-core pack
```

## Compare two Word files

The arguments to this function are browser `File` objects. For large files, run the comparison in a Web Worker so the page stays responsive.

```ts
import { parseDocxBuffer, semanticDiff, diffText } from "mergeclause-core/browser";

async function compare(original: File, revised: File) {
  const left = await parseDocxBuffer(new Uint8Array(await original.arrayBuffer()));
  const right = await parseDocxBuffer(new Uint8Array(await revised.arrayBuffer()));
  const result = semanticDiff(left.ast, right.ast, {
    leftLabel: original.name,
    rightLabel: revised.name,
    semantic: true,
  });
  return result.changes.map((change) => ({
    ...change,
    hunks: diffText(change.before, change.after),
  }));
}
```

Each hunk has an `op` of `equal`, `delete`, or `insert`, and a `text` string. Render document text and file names with `textContent`. For CLI-style output, call `formatSemanticDiff(result)` on the original result.

The browser reader uses the same archive limits and XML checks as the CLI. Its `file` property supports reading a part with `file.text(path)`. Merge, revision writing, clause history and other filesystem operations remain in the Node entry.

## Compare a PDF

Load the browser build of PDF.js and its matching worker from the same origin. After configuring the worker URL for your bundler, pass an open PDF.js document to `parsePdfDocument`. The caller closes it. This function returns the document tree directly, so it can replace either `left.ast` or `right.ast` above.

```ts
import { getDocument } from "pdfjs-dist/build/pdf.mjs";
import { parsePdfDocument } from "mergeclause-core/browser";

async function readPdf(file: File) {
  const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  try {
    return await parsePdfDocument(await task.promise);
  } finally {
    await task.destroy();
  }
}
```

PDF extraction requires a text layer. If either file has no readable text, tell the user to check for a scan and run OCR first. An empty result alone cannot establish that a scanned contract was unchanged.

## Bundle check

From the root, after the core build, the following command tests the browser module graph. The default `mergeclause-core` entry imports Node APIs and is intended for Node programs.

```sh
pnpm dlx esbuild@0.28.2 packages/core/dist/browser.js --bundle --platform=browser --format=esm --minify --outfile=/tmp/mergeclause-browser.js
gzip -nc /tmp/mergeclause-browser.js | wc -c
```

The full browser entry measured about 160 KiB compressed with esbuild 0.28.2. PDF.js and its worker are separate. A DOCX-only application can omit both.
