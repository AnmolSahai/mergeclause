import type { DocumentAst } from "../ast/schema.js";
import { DocxFile } from "../ooxml/docx-file.js";
import { parseDocxFile } from "./docx-content.js";

export interface ParsedDocx {
  ast: DocumentAst;
  file: DocxFile;
}

export async function parseDocx(path: string): Promise<ParsedDocx> {
  const file = await DocxFile.open(path);
  const ast = await parseDocxFile(file);
  return { ast, file };
}

export async function parseDocxBuffer(buf: Uint8Array): Promise<ParsedDocx> {
  const file = await DocxFile.fromBuffer(buf);
  const ast = await parseDocxFile(file);
  return { ast, file };
}
