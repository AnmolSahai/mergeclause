import type { SemanticDiff, SemanticChange } from "./semantic.js";
import { tagRank } from "./semantic.js";
import type { SemanticTag } from "../ast/schema.js";

export function formatSemanticDiff(diff: SemanticDiff): string {
  const lines = [
    `${diff.semantic ? "semantic" : "literal"} diff  ${diff.leftLabel}  ->  ${diff.rightLabel}`,
    `${diff.changes.length} legal change(s), ${diff.suppressed.length} suppressed`,
  ];
  for (const change of diff.changes) {
    const tags = [...change.tags].sort((a, b) => tagRank(a) - tagRank(b));
    lines.push("");
    lines.push(`${change.path}  [${tags.join(", ") || "TEXT"}]`);
    if (change.note) lines.push(`  ${change.note}`);
    if (change.before) lines.push(`  - ${oneLine(change.before)}`);
    if (change.after) lines.push(`  + ${oneLine(change.after)}`);
  }
  return lines.join("\n");
}

export function formatChangeTags(tags: readonly SemanticTag[]): string {
  return [...tags].sort((a, b) => tagRank(a) - tagRank(b)).join(", ");
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function changeSignature(change: SemanticChange): string {
  return `${change.path}|${formatChangeTags(change.tags)}|${change.note ?? ""}`;
}
