import { extname } from "node:path";
import type { DocumentAst } from "../ast/schema.js";
import { MergeclauseError } from "../errors.js";
import { parseDocx } from "./docx-parser.js";
import { parsePdf } from "./pdf-parser.js";

export async function parseFile(path: string): Promise<DocumentAst> {
  switch (extname(path).toLowerCase()) {
    case ".docx":
      return (await parseDocx(path)).ast;
    case ".pdf":
      return parsePdf(path);
    default:
      throw new MergeclauseError(`unsupported file type for ${path}`, 3, "usage");
  }
}
