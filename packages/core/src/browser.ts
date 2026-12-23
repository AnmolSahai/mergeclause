/** In-memory comparisons only. The caller supplies PDF.js and owns its document lifetime. */
import type { DocumentAst } from "./ast/schema.js";
import { openOfficeZip } from "./ooxml/safe-zip.js";
import { parseDocxFile, type DocxReader } from "./parsers/docx-content.js";

export type { DocumentAst, Clause, SemanticTag } from "./ast/schema.js";
export { semanticDiff, type SemanticDiff, type SemanticChange, type SuppressedNoise } from "./diff/compare.js";
export { formatSemanticDiff } from "./diff/pretty.js";
export { diffText, type TextHunk } from "./diff/token-diff.js";
export { MergeclauseError } from "./errors.js";
export { PACKAGE_LIMITS } from "./ooxml/limits.js";
export { parsePdfDocument, type PdfDocumentProxy } from "./parsers/pdf-content.js";

/** Read a DOCX through the same ZIP limits and XML validation used by the CLI. */
export async function parseDocxBuffer(buf: Uint8Array): Promise<{ ast: DocumentAst; file: DocxReader }> {
  const zip = await openOfficeZip(buf);
  const file: DocxReader = {
    async text(path) {
      return zip.file(path)?.async("string");
    },
  };
  return { ast: await parseDocxFile(file), file };
}
