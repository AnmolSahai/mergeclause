import { alignClauses, type Alignment } from "./align.js";
import type { Clause, DocumentAst, SemanticTag } from "../ast/schema.js";
import { SEMANTIC_TAGS } from "../ast/schema.js";
import { neutralizeCrossRefs } from "../ast/terms.js";
import { canonicalCompareText, negationTokens, numericValues, sameSequence, stripCrossRefTargets } from "../ast/text.js";
import { parseFile } from "../parsers/parse.js";

export interface SemanticChange {
  clauseId: string;
  paraId?: string;
  path: string;
  index: number;
  tags: SemanticTag[];
  before: string;
  after: string;
  alignment: Alignment["method"];
  moved: boolean;
  note?: string;
}

export interface SuppressedNoise {
  kind: "formatting" | "renumber" | "move";
  path: string;
  detail: string;
}

export interface SemanticDiff {
  leftLabel: string;
  rightLabel: string;
  semantic: boolean;
  changes: SemanticChange[];
  suppressed: SuppressedNoise[];
}

export async function semanticDiffFiles(leftPath: string, rightPath: string, semantic = true): Promise<SemanticDiff> {
  const [left, right] = await Promise.all([parseFile(leftPath), parseFile(rightPath)]);
  return semanticDiff(left, right, { leftLabel: leftPath, rightLabel: rightPath, semantic });
}

export function semanticDiff(
  left: DocumentAst,
  right: DocumentAst,
  options: { leftLabel: string; rightLabel: string; semantic?: boolean },
): SemanticDiff {
  const semantic = options.semantic !== false;
  const alignments = alignClauses(left.clauses, right.clauses);
  if (!semantic) return literalDiff(alignments, options.leftLabel, options.rightLabel);
  const driftNotes = definitionDrift(left, right, alignments);
  const brokenNotes = brokenCrossRefs(left, right, alignments);
  const leftStable = stableLabelMap(left, alignments, "left");
  const rightStable = stableLabelMap(right, alignments, "right");
  const changes: SemanticChange[] = [];
  const suppressed: SuppressedNoise[] = [];

  alignments.forEach((alignment, index) => {
    if (alignment.left && alignment.right) {
      const pair = diffPair(alignment.left, alignment.right, {
        index,
        alignment: alignment.method,
        moved: alignment.moved,
        drift: driftNotes.get(alignment.right.id),
        broken: brokenNotes.get(alignment.right.id),
        leftStable,
        rightStable,
      });
      suppressed.push(...pair.suppressed);
      if (pair.change) changes.push(pair.change);
      return;
    }
    if (canonicalCompareText(alignment.left?.text ?? alignment.right?.text ?? "").length === 0 && !(alignment.left && alignment.right)) {
      return;
    }
    if (alignment.right) {
      const tags: SemanticTag[] = [];
      if (!alignment.right.hasTrackedChanges) tags.push("SILENT_EDIT");
      const broken = brokenNotes.get(alignment.right.id);
      if (broken) tags.push("BROKEN_CROSS_REF");
      changes.push(changeFrom(alignment.right, index, "right-only", false, sortTags(tags), "", alignment.right.text, broken));
      return;
    }
    if (alignment.left) {
      const tags: SemanticTag[] = [];
      if (!alignment.left.hasTrackedChanges) tags.push("SILENT_EDIT");
      changes.push(changeFrom(alignment.left, index, "left-only", false, sortTags(tags), alignment.left.text, ""));
    }
  });

  return {
    leftLabel: options.leftLabel,
    rightLabel: options.rightLabel,
    semantic: true,
    changes,
    suppressed,
  };
}

function diffPair(
  left: Clause,
  right: Clause,
  ctx: {
    index: number;
    alignment: Alignment["method"];
    moved: boolean;
    drift?: string;
    broken?: string;
    leftStable: Map<string, string>;
    rightStable: Map<string, string>;
  },
): { change?: SemanticChange; suppressed: SuppressedNoise[] } {
  const suppressed: SuppressedNoise[] = [];
  const tags: SemanticTag[] = [];
  const notes: string[] = [];
  if (ctx.drift) {
    tags.push("DEFINED_TERM_DRIFT");
    notes.push(ctx.drift);
  }
  if (ctx.broken) {
    tags.push("BROKEN_CROSS_REF");
    notes.push(ctx.broken);
  }
  const bodySame = canonicalCompareText(left.body) === canonicalCompareText(right.body);
  const neutralizedSame =
    canonicalCompareText(neutralizeCrossRefs(left.body, ctx.leftStable)) ===
    canonicalCompareText(neutralizeCrossRefs(right.body, ctx.rightStable));
  if (bodySame || neutralizedSame) {
    if ((left.numbering?.label ?? "") !== (right.numbering?.label ?? "")) {
      suppressed.push({
        kind: "renumber",
        path: right.path,
        detail: `${left.numbering?.label ?? "(none)"} -> ${right.numbering?.label ?? "(none)"}`,
      });
    }
    if (
      bodySame &&
      left.text !== right.text &&
      canonicalCompareText(left.text) === canonicalCompareText(right.text)
    ) {
      suppressed.push({ kind: "formatting", path: right.path, detail: "whitespace, soft hyphen, or ligature only" });
    } else if (!bodySame && neutralizedSame) {
      suppressed.push({ kind: "renumber", path: right.path, detail: "cross-reference numbers follow the same clauses" });
    }
    if (ctx.moved) {
      suppressed.push({ kind: "move", path: right.path, detail: `index ${left.index} -> ${right.index}` });
    }
  } else {
    if (!sameSequence(numericValues(stripCrossRefTargets(left.body)), numericValues(stripCrossRefTargets(right.body)))) {
      tags.push("NUMERIC_MUTATION");
    }
    if (!sameSequence(negationTokens(left.body), negationTokens(right.body))) tags.push("NEGATION_FLIP");
    if (!right.hasTrackedChanges) tags.push("SILENT_EDIT");
  }
  if (tags.length === 0 && (bodySame || neutralizedSame)) return { suppressed };
  const note = notes.join("; ");
  const change = changeFrom(right, ctx.index, ctx.alignment, ctx.moved, sortTags(tags), left.text, right.text, note || undefined);
  return { change, suppressed };
}

function changeFrom(
  clause: Clause,
  index: number,
  alignment: Alignment["method"],
  moved: boolean,
  tags: SemanticTag[],
  before: string,
  after: string,
  note?: string,
): SemanticChange {
  const change: SemanticChange = {
    clauseId: clause.id,
    path: clause.path,
    index,
    tags,
    before,
    after,
    alignment,
    moved,
  };
  if (clause.paraId) change.paraId = clause.paraId;
  if (note) change.note = note;
  return change;
}

function definitionDrift(left: DocumentAst, _right: DocumentAst, alignments: readonly Alignment[]): Map<string, string> {
  const notes = new Map<string, string>();
  const rightByLeft = new Map<string, Clause>();
  for (const alignment of alignments) {
    if (alignment.left && alignment.right) rightByLeft.set(alignment.left.id, alignment.right);
  }
  for (const clause of left.clauses) {
    const partner = rightByLeft.get(clause.id);
    if (!partner) continue;
    for (const definition of clause.definitions) {
      const sameTerm = partner.definitions.find((candidate) => candidate.term === definition.term);
      const sameBody = partner.definitions.find(
        (candidate) =>
          candidate.definition.length >= 10 &&
          canonicalCompareText(candidate.definition) === canonicalCompareText(definition.definition),
      );
      if (sameTerm && canonicalCompareText(sameTerm.definition) !== canonicalCompareText(definition.definition)) {
        notes.set(partner.id, `defined term "${definition.term}" changed`);
      } else if (!sameTerm && sameBody && sameBody.term !== definition.term) {
        notes.set(partner.id, `defined term "${definition.term}" renamed to "${sameBody.term}"`);
      }
    }
  }
  return notes;
}

function brokenCrossRefs(left: DocumentAst, right: DocumentAst, alignments: readonly Alignment[]): Map<string, string> {
  const leftLabels = labelOwners(left);
  const rightLabels = labelOwners(right);
  const partnerOfLeft = new Map<string, string>();
  for (const alignment of alignments) {
    if (alignment.left && alignment.right) partnerOfLeft.set(alignment.left.id, alignment.right.id);
  }
  const notes = new Map<string, string[]>();
  for (const clause of right.clauses) {
    for (const ref of clause.crossRefs) {
      const rightOwner = rightLabels.get(ref.target);
      const leftOwner = leftLabels.get(ref.target);
      if (!rightOwner) {
        if (leftOwner) pushNote(notes, clause.id, `${ref.raw} does not resolve`);
        continue;
      }
      if (leftOwner) {
        const partner = partnerOfLeft.get(leftOwner);
        if (partner && partner !== rightOwner) {
          pushNote(notes, clause.id, `${ref.raw} now points at a different clause`);
        }
      }
    }
  }
  return new Map([...notes].map(([id, list]) => [id, [...new Set(list)].join("; ")]));
}

function pushNote(notes: Map<string, string[]>, id: string, note: string): void {
  const list = notes.get(id) ?? [];
  list.push(note);
  notes.set(id, list);
}

function labelOwners(doc: DocumentAst): Map<string, string> {
  const labels = new Map<string, string>();
  for (const clause of doc.clauses) {
    if (clause.numbering) labels.set(clause.numbering.label, clause.id);
  }
  return labels;
}

function stableLabelMap(doc: DocumentAst, alignments: readonly Alignment[], side: "left" | "right"): Map<string, string> {
  const partner = new Map<string, string>();
  for (const alignment of alignments) {
    if (!alignment.left || !alignment.right) continue;
    if (side === "right") partner.set(alignment.right.id, alignment.left.id);
  }
  const map = new Map<string, string>();
  for (const clause of doc.clauses) {
    if (!clause.numbering) continue;
    const stable = side === "left" ? clause.id : (partner.get(clause.id) ?? clause.id);
    map.set(clause.numbering.label, stable);
  }
  return map;
}

function literalDiff(alignments: readonly Alignment[], leftLabel: string, rightLabel: string): SemanticDiff {
  const changes: SemanticChange[] = [];
  alignments.forEach((alignment, index) => {
    const before = alignment.left?.text ?? "";
    const after = alignment.right?.text ?? "";
    if (canonicalCompareText(before) === canonicalCompareText(after)) return;
    const clause = alignment.right ?? alignment.left;
    if (!clause) return;
    changes.push(changeFrom(clause, index, alignment.method, alignment.moved, [], before, after));
  });
  return { leftLabel, rightLabel, semantic: false, changes, suppressed: [] };
}

export function sortTags(tags: Iterable<SemanticTag>): SemanticTag[] {
  const present = new Set(tags);
  return SEMANTIC_TAGS.filter((tag) => present.has(tag));
}

export function tagRank(tag: SemanticTag): number {
  switch (tag) {
    case "SILENT_EDIT":
      return 0;
    case "NUMERIC_MUTATION":
      return 1;
    case "NEGATION_FLIP":
      return 2;
    case "DEFINED_TERM_DRIFT":
      return 3;
    case "BROKEN_CROSS_REF":
      return 4;
    default: {
      const neverTag: never = tag;
      return neverTag;
    }
  }
}
