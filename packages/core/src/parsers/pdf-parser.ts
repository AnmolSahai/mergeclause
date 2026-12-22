import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { DocumentAst } from "../ast/schema.js";
import { parsePdfDocument } from "./pdf-content.js";

export { stripRunningMatter, type PdfLine } from "./pdf-content.js";

const require = createRequire(import.meta.url);
const workerPath = require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
const standardFonts = join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts");
GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;

/** pdf.js appends font file names to this URL, so it has to end in a slash on every platform. */
function directoryUrl(path: string): string {
  const url = pathToFileURL(path);
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
}

export async function parsePdf(path: string): Promise<DocumentAst> {
  const data = new Uint8Array(await readFile(path));
  return parsePdfBytes(data);
}

export async function parsePdfBytes(data: Uint8Array): Promise<DocumentAst> {
  const task = getDocument({
    data,
    isEvalSupported: false,
    useSystemFonts: false,
    standardFontDataUrl: directoryUrl(standardFonts),
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    return await parsePdfDocument(doc);
  } finally {
    await doc.destroy();
  }
}
