import { parseFile } from "../parsers/parse.js";
import { semanticDiff, type SemanticDiff } from "./compare.js";

export * from "./compare.js";

export async function semanticDiffFiles(leftPath: string, rightPath: string, semantic = true): Promise<SemanticDiff> {
  const [left, right] = await Promise.all([parseFile(leftPath), parseFile(rightPath)]);
  return semanticDiff(left, right, { leftLabel: leftPath, rightLabel: rightPath, semantic });
}
