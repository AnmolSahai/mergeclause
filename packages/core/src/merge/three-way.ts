import { ALIGN_MATCH_THRESHOLD, alignClauses, jaccard, shingles } from "../diff/align.js";
import { replaceFile } from "../fs/replace-file.js";
import type { Clause, CommentModel, ResolutionChoice } from "../ast/schema.js";
import { canonicalCompareText } from "../ast/text.js";
import { MergeclauseError } from "../errors.js";
import { PRODUCT_TITLE } from "../product.js";
import { parseDocx, type ParsedDocx } from "../parsers/docx-parser.js";
import { DocxFile } from "../ooxml/docx-file.js";
import { addCommentAnchors, splitParagraph } from "../ooxml/paragraphs.js";
import { CONTENT_TYPES, REL_TYPES, wordDate } from "../ooxml/xml.js";
import { ensureContentOverride, ensureRelationship } from "../ooxml/xml.js";
import {
  commentKey,
  ensureCommentStyles,
  mergeCommentModels,
  renderCommentsExtendedXml,
  renderCommentsExtensibleXml,
  renderCommentsIdsXml,
  renderCommentsXml,
  renderPeopleXml,
  type CommentDraft,
} from "./comments.js";
import { commentSpans, placeCommentSpans, type CommentSpan } from "./comment-place.js";
import { insertedParagraph, revisionRuns, rewriteDocument, type ParagraphPiece } from "./ooxml-writer.js";
import { applyParagraphHunks, rewriteParagraphText } from "./run-edit.js";
import { planSentenceMerge, type AttributedHunk } from "./sentence-merge.js";
import { mergeStoryParts } from "./stories.js";
import { applyTablePlan, planTableRows } from "./tables.js";
import { collectRevisionIds, stampPlaceholderIds } from "../ooxml/revision-ids.js";

export interface MergeConflict {
  id: string;
  paraId?: string;
  /** Internal clause path (`2`, `p19`). Not shown as the comment's clause name. */
  path: string;
  /** Heading, clause number, or a short quote of the base text. */
  label: string;
  baseText: string;
  leftText: string;
  rightText: string;
  leftDeleted: boolean;
  rightDeleted: boolean;
  commentId: string;
}

export interface MergeResult {
  docx: Uint8Array;
  conflicts: MergeConflict[];
  warnings: string[];
  untouchedParaIds: string[];
  revisionIds: number[];
  revisionIdsMonotonic: boolean;
  commentIds: string[];
}

export interface MergeInput {
  base: ParsedDocx;
  left: ParsedDocx;
  right: ParsedDocx;
  leftAuthor?: string;
  rightAuthor?: string;
  date?: string;
  resolutions?: Record<string, ResolutionChoice>;
}

type RowStatus =
  | "unchanged"
  | "left"
  | "right"
  | "both-same"
  | "deleted-left"
  | "deleted-right"
  | "deleted-both"
  | "merged"
  | "conflict";

interface SideView {
  byBase: Map<string, Clause>;
  deleted: Set<string>;
  inserts: Array<{ clause: Clause; afterBaseId: string | null }>;
}

interface Row {
  base: Clause;
  status: RowStatus;
  conflictId?: string;
  leftDeleted: boolean;
  rightDeleted: boolean;
  hunks?: AttributedHunk[];
}

type InsertPlan =
  | { type: "insert"; clause: Clause; author: "left" | "right" }
  | { type: "conflict"; left: Clause; right: Clause; conflictId: string; paraId: string };

export async function mergeFiles(options: {
  basePath: string;
  leftPath: string;
  rightPath: string;
  outPath: string;
  conflictsPath?: string;
  leftAuthor?: string;
  rightAuthor?: string;
  date?: string;
  resolutions?: Record<string, ResolutionChoice>;
}): Promise<MergeResult> {
  const [base, left, right] = await Promise.all([
    parseDocx(options.basePath),
    parseDocx(options.leftPath),
    parseDocx(options.rightPath),
  ]);
  const result = await mergeDocuments({
    base,
    left,
    right,
    ...(options.leftAuthor ? { leftAuthor: options.leftAuthor } : {}),
    ...(options.rightAuthor ? { rightAuthor: options.rightAuthor } : {}),
    ...(options.date ? { date: options.date } : {}),
    ...(options.resolutions ? { resolutions: options.resolutions } : {}),
  });
  await replaceFile(options.outPath, result.docx);
  const conflictsPath = options.conflictsPath ?? "conflicts.json";
  await replaceFile(
    conflictsPath,
    `${JSON.stringify({ conflicts: result.conflicts, warnings: result.warnings }, null, 2)}\n`,
  );
  return result;
}

export async function mergeDocuments(input: MergeInput): Promise<MergeResult> {
  const leftAuthor = input.leftAuthor ?? "Left";
  const rightAuthor = input.rightAuthor ?? "Right";
  const date = wordDate(input.date ?? new Date().toISOString());
  const warnings: string[] = [];
  const [baseXml, leftXml, rightXml] = await Promise.all([
    input.base.file.text("word/document.xml"),
    input.left.file.text("word/document.xml"),
    input.right.file.text("word/document.xml"),
  ]);
  if (!baseXml) throw new MergeclauseError("base docx is missing word/document.xml", 3, "invalid");
  const tables = planTableRows(baseXml, leftXml ?? baseXml, rightXml ?? baseXml);
  warnings.push(...tables.warnings);
  const leftView = mapSide(input.base.ast.clauses, input.left.ast.clauses);
  const rightView = mapSide(input.base.ast.clauses, input.right.ast.clauses);
  filterInserts(leftView, tables.skipParaIds);
  filterInserts(rightView, tables.skipParaIds);
  const rows = input.base.ast.clauses.map((clause) => classifyRow(clause, leftView, rightView));
  refineRows(rows, leftView, rightView, leftAuthor, rightAuthor);
  warnUnsupported(rows, leftView, rightView, warnings);
  let conflictCounter = 1;
  for (const row of rows) {
    if (row.status === "conflict") {
      row.conflictId = String(conflictCounter);
      conflictCounter += 1;
    }
  }
  const usedParaIds = new Set(input.base.ast.clauses.flatMap((clause) => (clause.paraId ? [clause.paraId] : [])));
  const insertPlans = new Map<string | null, InsertPlan[]>();
  const anchors = new Set<string | null>([null, ...input.base.ast.clauses.map((clause) => clause.id)]);
  for (const anchor of anchors) {
    const plans = planInserts(leftView, rightView, anchor);
    for (const plan of plans) {
      if (plan.type === "conflict") {
        plan.conflictId = String(conflictCounter);
        plan.paraId = allocateParaId(usedParaIds);
        conflictCounter += 1;
      }
    }
    if (plans.length > 0) insertPlans.set(anchor, plans);
  }
  const resolutions = input.resolutions ?? {};
  assertKnownResolutions(rows, insertPlans, resolutions);
  applyResolutions(rows, insertPlans, resolutions);

  const extras: CommentDraft[] = [];
  for (const row of rows) {
    if (row.status !== "conflict" || !row.conflictId) continue;
    extras.push(conflictDraft(row, leftView, rightView, leftAuthor, rightAuthor, date));
  }
  const paraIdOfAnchor = new Map(input.base.ast.clauses.flatMap((clause) => (clause.paraId ? [[clause.id, clause.paraId] as const] : [])));
  const firstParaId = input.base.ast.clauses.find((clause) => clause.paraId)?.paraId;
  for (const [anchor, plans] of insertPlans) {
    const host = anchor === null ? firstParaId : paraIdOfAnchor.get(anchor);
    for (const plan of plans) {
      if (plan.type !== "conflict") continue;
      const anchorParaId = host ?? plan.paraId;
      extras.push({
        author: PRODUCT_TITLE,
        date,
        ...(anchorParaId ? { anchorParaId } : {}),
        text: conflictText({
          id: plan.conflictId,
          label: clauseConflictLabel(plan.left),
          leftAuthor,
          rightAuthor,
          leftText: plan.left.text,
          rightText: plan.right.text,
        }),
      });
    }
  }

  const mergedComments = mergeCommentModels({
    base: input.base.ast.comments,
    incoming: [...input.left.ast.comments, ...input.right.ast.comments],
    extras,
    people: [...input.base.ast.people, ...input.left.ast.people, ...input.right.ast.people],
  });
  const baseCommentIds = new Set(input.base.ast.comments.map((comment) => comment.id));
  const idByKey = new Map(mergedComments.comments.map((comment) => [commentKey(comment), comment.id]));
  const inputKeys = new Set(
    [...input.base.ast.comments, ...input.left.ast.comments, ...input.right.ast.comments].map((comment) => commentKey(comment)),
  );
  const placedCommentIds = new Set<string>();
  const spansByBase = new Map<string, CommentSpan[]>();
  const spansByInsert = new Map<string, CommentSpan[]>();
  const collectSpans = (
    comments: readonly CommentModel[],
    clauses: readonly Clause[],
    view: SideView,
  ): void => {
    const baseOfSide = new Map<string, string>();
    for (const [baseId, clause] of view.byBase) baseOfSide.set(clause.id, baseId);
    const byLocalId = new Map(comments.map((comment) => [comment.id, comment]));
    for (const clause of clauses) {
      if (!clause.rawXml) continue;
      for (const span of commentSpans(clause.rawXml)) {
        const source = byLocalId.get(span.id);
        if (!source) continue;
        const outputId = idByKey.get(commentKey(source));
        if (!outputId || baseCommentIds.has(outputId) || placedCommentIds.has(outputId)) continue;
        placedCommentIds.add(outputId);
        const placement: CommentSpan = { id: outputId, start: span.start, end: span.end };
        const baseId = baseOfSide.get(clause.id);
        if (baseId) {
          const list = spansByBase.get(baseId) ?? [];
          list.push(placement);
          spansByBase.set(baseId, list);
        } else {
          const list = spansByInsert.get(clause.id) ?? [];
          list.push(placement);
          spansByInsert.set(clause.id, list);
        }
      }
    }
  };
  collectSpans(input.left.ast.comments, input.left.ast.clauses, leftView);
  collectSpans(input.right.ast.comments, input.right.ast.clauses, rightView);

  const conflictIdsByPara = new Map<string, string[]>();
  for (const comment of mergedComments.comments) {
    if (inputKeys.has(commentKey(comment)) || !comment.anchorParaId) continue;
    const list = conflictIdsByPara.get(comment.anchorParaId) ?? [];
    list.push(comment.id);
    conflictIdsByPara.set(comment.anchorParaId, list);
  }
  const orphanInsertIds = new Map<string, string[]>();
  for (const [anchor, plans] of insertPlans) {
    const host = anchor === null ? firstParaId : paraIdOfAnchor.get(anchor);
    if (!host) continue;
    for (const plan of plans) {
      if (plan.type !== "conflict") continue;
      for (const clause of [plan.left, plan.right]) {
        for (const span of spansByInsert.get(clause.id) ?? []) {
          const list = orphanInsertIds.get(host) ?? [];
          list.push(span.id);
          orphanInsertIds.set(host, list);
        }
      }
    }
  }
  const usedTwins = new Set<string>();
  const spansForInsert = (plan: InsertPlan, afterBaseId: string | null): CommentSpan[] => {
    if (plan.type !== "insert") return [];
    const own = spansByInsert.get(plan.clause.id) ?? [];
    const other = plan.author === "left" ? rightView : leftView;
    const twin = other.inserts.find(
      (item) =>
        !usedTwins.has(item.clause.id) &&
        item.afterBaseId === afterBaseId &&
        item.clause.id !== plan.clause.id &&
        canonicalCompareText(item.clause.text) === canonicalCompareText(plan.clause.text),
    );
    if (twin) usedTwins.add(twin.clause.id);
    return [...own, ...(twin ? (spansByInsert.get(twin.clause.id) ?? []) : [])];
  };

  const pieces: ParagraphPiece[] = [];
  const untouchedParaIds: string[] = [];
  const leading = insertPlans.get(null) ?? [];
  for (const plan of leading) {
    const rendered = renderInsert(plan, leftAuthor, rightAuthor, date, usedParaIds, spansForInsert(plan, null));
    if (rendered) pieces.push(rendered);
  }
  for (const row of rows) {
    const paraId = row.base.paraId;
    const extraIds = paraId ? [...(conflictIdsByPara.get(paraId) ?? []), ...(orphanInsertIds.get(paraId) ?? [])] : [];
    let piece = renderRow(row, leftView, rightView, leftAuthor, rightAuthor, date, extraIds, warnings);
    const spans = spansByBase.get(row.base.id) ?? [];
    if (spans.length > 0) piece = { xml: placeCommentSpans(piece.xml, spans), frozen: false };
    pieces.push({ anchor: row.base.index, ...piece });
    if (piece.frozen && paraId) untouchedParaIds.push(paraId);
    for (const plan of insertPlans.get(row.base.id) ?? []) {
      const rendered = renderInsert(plan, leftAuthor, rightAuthor, date, usedParaIds, spansForInsert(plan, row.base.id));
      if (rendered) pieces.push({ ...rendered, anchor: row.base.index });
    }
  }

  const rewritten = rewriteDocument(baseXml, pieces);
  let documentXml = applyTablePlan(rewritten.documentXml, tables, leftAuthor, rightAuthor, date);
  const reserved = new Set(collectRevisionIds(documentXml));
  documentXml = stampPlaceholderIds(documentXml, reserved);
  const revisionIds = collectRevisionIds(documentXml);
  if (new Set(revisionIds).size !== revisionIds.length) {
    throw new MergeclauseError("merge produced duplicate w:ins/w:del ids", 3, "invalid");
  }
  const file = await input.base.file.clone();
  file.setText("word/document.xml", ensureDocumentNamespaces(documentXml));
  warnings.push(
    ...(await mergeStoryParts({
      base: file,
      left: input.left.file,
      right: input.right.file,
      leftAuthor,
      rightAuthor,
      date,
    })),
  );
  if (mergedComments.comments.length > 0) {
    file.setText("word/comments.xml", renderCommentsXml(mergedComments.comments));
    file.setText("word/commentsExtended.xml", renderCommentsExtendedXml(mergedComments.comments));
    file.setText("word/commentsIds.xml", renderCommentsIdsXml(mergedComments.comments));
    file.setText("word/commentsExtensible.xml", renderCommentsExtensibleXml(mergedComments.comments));
    file.setText("word/people.xml", renderPeopleXml(mergedComments.people));
    await ensureCommentParts(file);
  }
  await file.assertWellFormed();
  if ((await file.xmlParts()).some((part) => /<w:customXml\b/.test(part.xml))) {
    warnings.push("output contains w:customXml; Word will strip the wrapper and keep the contents");
  }
  const conflicts = materializeConflicts(rows, insertPlans, leftView, rightView, mergedComments.comments);
  return {
    docx: await file.toBuffer(),
    conflicts,
    warnings,
    untouchedParaIds,
    revisionIds,
    revisionIdsMonotonic: rewritten.monotonic && isMonotonic(revisionIds),
    commentIds: mergedComments.comments.map((comment) => comment.id),
  };
}

const W14_NS = "http://schemas.microsoft.com/office/word/2010/wordml";

/** Inserted paragraphs carry w14:paraId. A source document that never declared w14 is otherwise invalid. */
function ensureDocumentNamespaces(xml: string): string {
  if (!/\bw14:/.test(xml)) return xml;
  return xml.replace(/<w:document\b([^>]*)>/, (open: string, attrs: string) => {
    if (attrs.includes("xmlns:w14=")) return open;
    return `<w:document${attrs} xmlns:w14="${W14_NS}">`;
  });
}

function isMonotonic(ids: readonly number[]): boolean {
  for (let index = 1; index < ids.length; index += 1) {
    if ((ids[index] ?? 0) <= (ids[index - 1] ?? 0)) return false;
  }
  return true;
}

function filterInserts(view: SideView, skip: ReadonlySet<string>): void {
  view.inserts = view.inserts.filter((item) => !item.clause.paraId || !skip.has(item.clause.paraId));
}

function warnUnsupported(rows: readonly Row[], left: SideView, right: SideView, warnings: string[]): void {
  for (const row of rows) {
    const raw = row.base.rawXml ?? "";
    if (!/<m:oMath\b|<w:altChunk\b|<w:subDoc\b/.test(raw)) continue;
    const leftRaw = left.byBase.get(row.base.id)?.rawXml;
    const rightRaw = right.byBase.get(row.base.id)?.rawXml;
    if ((leftRaw && leftRaw !== raw) || (rightRaw && rightRaw !== raw)) {
      warnings.push(`unsupported content in ${row.base.path}; left unchanged`);
    }
  }
}

function refineRows(rows: Row[], left: SideView, right: SideView, leftAuthor: string, rightAuthor: string): void {
  for (const row of rows) {
    if (row.status !== "conflict" || row.leftDeleted || row.rightDeleted) continue;
    const leftText = left.byBase.get(row.base.id)?.text ?? "";
    const rightText = right.byBase.get(row.base.id)?.text ?? "";
    const plan = planSentenceMerge(row.base.text, leftText, rightText, leftAuthor, rightAuthor);
    if (!plan.conflict) {
      row.status = "merged";
      row.hunks = plan.hunks;
      continue;
    }
    if (plan.hasEdits) row.hunks = plan.hunks;
  }
}

function mapSide(base: readonly Clause[], side: readonly Clause[]): SideView {
  const alignments = alignClauses(base, side);
  const byBase = new Map<string, Clause>();
  const deleted = new Set<string>();
  for (const alignment of alignments) {
    if (alignment.left && alignment.right) byBase.set(alignment.left.id, alignment.right);
    if (alignment.left && !alignment.right) deleted.add(alignment.left.id);
  }
  const inserts: SideView["inserts"] = [];
  let lastBase: string | null = null;
  for (const clause of side) {
    const alignment = alignments.find((item) => item.right?.id === clause.id);
    if (alignment?.left) {
      lastBase = alignment.left.id;
      continue;
    }
    inserts.push({ clause, afterBaseId: lastBase });
  }
  return { byBase, deleted, inserts };
}

function classifyRow(base: Clause, left: SideView, right: SideView): Row {
  if (!left.byBase.has(base.id) && !left.deleted.has(base.id)) {
    throw new MergeclauseError(`failed to align base clause ${base.path} with the left document`, 3, "invalid");
  }
  if (!right.byBase.has(base.id) && !right.deleted.has(base.id)) {
    throw new MergeclauseError(`failed to align base clause ${base.path} with the right document`, 3, "invalid");
  }
  const leftDeleted = left.deleted.has(base.id);
  const rightDeleted = right.deleted.has(base.id);
  const leftText = leftDeleted ? null : canonicalCompareText(left.byBase.get(base.id)?.text ?? base.text);
  const rightText = rightDeleted ? null : canonicalCompareText(right.byBase.get(base.id)?.text ?? base.text);
  const baseText = canonicalCompareText(base.text);
  const leftChanged = leftDeleted || leftText !== baseText;
  const rightChanged = rightDeleted || rightText !== baseText;
  let status: RowStatus;
  if (!leftChanged && !rightChanged) status = "unchanged";
  else if (leftChanged && !rightChanged) status = leftDeleted ? "deleted-left" : "left";
  else if (!leftChanged && rightChanged) status = rightDeleted ? "deleted-right" : "right";
  else if (leftDeleted && rightDeleted) status = "deleted-both";
  else if (leftText !== null && leftText === rightText) status = "both-same";
  else status = "conflict";
  return { base, status, leftDeleted, rightDeleted };
}

function planInserts(left: SideView, right: SideView, anchor: string | null): InsertPlan[] {
  const leftIns = left.inserts.filter((item) => item.afterBaseId === anchor).map((item) => item.clause);
  const rightIns = right.inserts.filter((item) => item.afterBaseId === anchor).map((item) => item.clause);
  if (leftIns.length === 0 && rightIns.length === 0) return [];
  // One side's own order is the author's order. Both sides are sorted by text so
  // merge(base, L, R) and merge(base, R, L) accept the same paragraph sequence.
  if (leftIns.length === 0) return rightIns.map((clause) => ({ type: "insert", clause, author: "right" }));
  if (rightIns.length === 0) return leftIns.map((clause) => ({ type: "insert", clause, author: "left" }));
  if (sameTextSequence(leftIns, rightIns)) return leftIns.map((clause) => ({ type: "insert", clause, author: "left" }));
  const plans = pairInsertedClauses(leftIns, rightIns);
  plans.sort((a, b) => compareText(insertSortKey(a), insertSortKey(b)));
  return plans;
}

function sameTextSequence(left: readonly Clause[], right: readonly Clause[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((clause, index) => canonicalCompareText(clause.text) === canonicalCompareText(right[index]?.text ?? ""));
}

function pairInsertedClauses(left: readonly Clause[], right: readonly Clause[]): InsertPlan[] {
  const candidates: Array<{ leftIndex: number; rightIndex: number; score: number; key: string }> = [];
  for (let leftIndex = 0; leftIndex < left.length; leftIndex += 1) {
    const leftClause = left[leftIndex];
    if (!leftClause) continue;
    const leftKey = canonicalCompareText(leftClause.text);
    for (let rightIndex = 0; rightIndex < right.length; rightIndex += 1) {
      const rightClause = right[rightIndex];
      if (!rightClause) continue;
      const rightKey = canonicalCompareText(rightClause.text);
      const score = leftKey === rightKey ? 1 : jaccard(shingles(leftKey), shingles(rightKey));
      if (score < ALIGN_MATCH_THRESHOLD) continue;
      const key = leftKey < rightKey ? `${leftKey}\n${rightKey}` : `${rightKey}\n${leftKey}`;
      candidates.push({ leftIndex, rightIndex, score, key });
    }
  }
  candidates.sort((a, b) => b.score - a.score || compareText(a.key, b.key));
  const usedLeft = new Set<number>();
  const usedRight = new Set<number>();
  const plans: InsertPlan[] = [];
  for (const candidate of candidates) {
    if (usedLeft.has(candidate.leftIndex) || usedRight.has(candidate.rightIndex)) continue;
    usedLeft.add(candidate.leftIndex);
    usedRight.add(candidate.rightIndex);
    const leftClause = left[candidate.leftIndex];
    const rightClause = right[candidate.rightIndex];
    if (!leftClause || !rightClause) continue;
    if (canonicalCompareText(leftClause.text) === canonicalCompareText(rightClause.text)) {
      plans.push({ type: "insert", clause: leftClause, author: "left" });
      continue;
    }
    plans.push({ type: "conflict", left: leftClause, right: rightClause, conflictId: "", paraId: "" });
  }
  left.forEach((clause, index) => {
    if (!usedLeft.has(index)) plans.push({ type: "insert", clause, author: "left" });
  });
  right.forEach((clause, index) => {
    if (!usedRight.has(index)) plans.push({ type: "insert", clause, author: "right" });
  });
  return plans;
}

function insertSortKey(plan: InsertPlan): string {
  if (plan.type === "insert") return canonicalCompareText(plan.clause.text);
  const texts = [canonicalCompareText(plan.left.text), canonicalCompareText(plan.right.text)].sort((a, b) => compareText(a, b));
  return `conflict\n${texts[0] ?? ""}\n${texts[1] ?? ""}`;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function assertKnownResolutions(
  rows: readonly Row[],
  insertPlans: Map<string | null, InsertPlan[]>,
  resolutions: Record<string, ResolutionChoice>,
): void {
  const ids = Object.keys(resolutions);
  if (ids.length === 0) return;
  const valid = new Set<string>();
  for (const row of rows) {
    if (row.conflictId) valid.add(row.conflictId);
  }
  for (const plans of insertPlans.values()) {
    for (const plan of plans) {
      if (plan.type === "conflict") valid.add(plan.conflictId);
    }
  }
  const unknown = ids.filter((id) => !valid.has(id));
  if (unknown.length === 0) return;
  const listed = [...valid].sort((left, right) => compareText(left.padStart(8, "0"), right.padStart(8, "0")));
  const validText = listed.length > 0 ? listed.join(", ") : "(none)";
  const label = unknown.length === 1 ? "unknown conflict id" : "unknown conflict ids";
  throw new MergeclauseError(`${label} ${unknown.join(", ")}; valid ids: ${validText}`, 3, "usage");
}

function applyResolutions(
  rows: Row[],
  insertPlans: Map<string | null, InsertPlan[]>,
  resolutions: Record<string, ResolutionChoice>,
): void {
  for (const row of rows) {
    if (!row.conflictId || !(row.conflictId in resolutions)) continue;
    const choice = resolutions[row.conflictId]!;
    switch (choice) {
      case "left":
        row.status = row.leftDeleted ? "deleted-left" : "left";
        break;
      case "right":
        row.status = row.rightDeleted ? "deleted-right" : "right";
        break;
      case "base":
        row.status = "unchanged";
        break;
      default: {
        const neverChoice: never = choice;
        throw new MergeclauseError(`unknown resolution ${String(neverChoice)}`, 3, "usage");
      }
    }
    delete row.conflictId;
  }
  for (const [anchor, plans] of insertPlans) {
    insertPlans.set(
      anchor,
      plans.flatMap((plan) => {
        if (plan.type !== "conflict" || !(plan.conflictId in resolutions)) return [plan];
        const choice = resolutions[plan.conflictId]!;
        switch (choice) {
          case "left":
            return [{ type: "insert", clause: plan.left, author: "left" }];
          case "right":
            return [{ type: "insert", clause: plan.right, author: "right" }];
          case "base":
            return [];
          default: {
            const neverChoice: never = choice;
            throw new MergeclauseError(`unknown resolution ${String(neverChoice)}`, 3, "usage");
          }
        }
      }),
    );
  }
}

function renderRow(
  row: Row,
  left: SideView,
  right: SideView,
  leftAuthor: string,
  rightAuthor: string,
  date: string,
  extraCommentIds: readonly string[],
  warnings: string[],
): { xml: string; frozen: boolean } {
  const original = row.base.rawXml;
  if (!original) throw new MergeclauseError(`base clause ${row.base.path} has no source XML`, 3, "invalid");
  if (row.status === "unchanged" && extraCommentIds.length === 0) return { xml: original, frozen: true };
  if ((row.status === "merged" || row.status === "conflict") && row.hunks) {
    const applied = applyParagraphHunks(original, row.hunks, leftAuthor, date);
    warnings.push(...applied.warnings);
    return { xml: addCommentAnchors(applied.xml, extraCommentIds), frozen: false };
  }
  if (row.status === "unchanged" || row.status === "conflict") {
    return { xml: addCommentAnchors(original, extraCommentIds), frozen: false };
  }
  if (row.status === "deleted-left" || row.status === "deleted-right" || row.status === "deleted-both") {
    const author = row.status === "deleted-right" ? rightAuthor : leftAuthor;
    return { xml: addCommentAnchors(rewriteParagraphText(original, "", author, date), extraCommentIds), frozen: false };
  }
  const chosen = chosenClause(row, left, right);
  const author = row.status === "right" ? rightAuthor : leftAuthor;
  return {
    xml: addCommentAnchors(rewriteParagraphText(original, chosen?.text ?? row.base.text, author, date), extraCommentIds),
    frozen: false,
  };
}

function chosenClause(row: Row, left: SideView, right: SideView): Clause | undefined {
  switch (row.status) {
    case "left":
    case "both-same":
    case "deleted-left":
    case "deleted-both":
      return left.byBase.get(row.base.id);
    case "right":
    case "deleted-right":
      return right.byBase.get(row.base.id);
    case "merged":
      return left.byBase.get(row.base.id);
    case "unchanged":
    case "conflict":
      return row.base;
    default: {
      const neverStatus: never = row.status;
      throw new MergeclauseError(`unknown row status ${String(neverStatus)}`, 3, "invalid");
    }
  }
}

function renderInsert(
  plan: InsertPlan,
  leftAuthor: string,
  rightAuthor: string,
  date: string,
  usedParaIds: Set<string>,
  spans: readonly CommentSpan[],
): ParagraphPiece | undefined {
  if (plan.type === "conflict") {
    // The comment hangs on the neighboring base paragraph. A placeholder run
    // would be accepted text that is in neither draft, which trace rejects.
    return undefined;
  }
  const paraId = allocateParaId(usedParaIds);
  const author = plan.author === "left" ? leftAuthor : rightAuthor;
  let inner = revisionRuns([{ op: "insert", text: plan.clause.text }], author, date);
  if (spans.length > 0) inner = splitParagraph(placeCommentSpans(`<w:p>${inner}</w:p>`, spans)).inner;
  return { anchor: "lead", xml: insertedParagraph(paraId, inner, { author, date }), frozen: false };
}

function allocateParaId(used: Set<string>): string {
  let max = 0;
  for (const id of used) {
    if (/^[0-9A-Fa-f]+$/.test(id)) max = Math.max(max, Number.parseInt(id, 16));
  }
  let next = max + 1;
  let hex = next.toString(16).toUpperCase().padStart(8, "0");
  while (used.has(hex)) {
    next += 1;
    hex = next.toString(16).toUpperCase().padStart(8, "0");
  }
  used.add(hex);
  return hex;
}

function conflictDraft(
  row: Row,
  left: SideView,
  right: SideView,
  leftAuthor: string,
  rightAuthor: string,
  date: string,
): CommentDraft {
  const leftClause = left.byBase.get(row.base.id);
  const rightClause = right.byBase.get(row.base.id);
  return {
    author: PRODUCT_TITLE,
    date,
    ...(row.base.paraId ? { anchorParaId: row.base.paraId } : {}),
    text: conflictText({
      id: row.conflictId ?? "",
      label: clauseConflictLabel(row.base),
      leftAuthor,
      rightAuthor,
      leftText: left.deleted.has(row.base.id) ? "" : (leftClause?.text ?? ""),
      rightText: right.deleted.has(row.base.id) ? "" : (rightClause?.text ?? ""),
    }),
  };
}

const SNIPPET_LIMIT = 60;

export function clauseConflictLabel(clause: Pick<Clause, "text" | "body" | "prefixRaw" | "numbering">): string {
  const title = headingTitle(clause.body || clause.text);
  if (clause.numbering && title) return `${numberDisplay(clause.prefixRaw, clause.numbering.label)} ${title}`.replace(/\s+/gu, " ");
  if (clause.numbering) return clause.numbering.label;
  return quoteSnippet(clause.text);
}

function numberDisplay(prefixRaw: string, label: string): string {
  const written = prefixRaw.trim();
  if (written) return written;
  if (/^\d+$/u.test(label)) return `${label}.`;
  return label;
}

/** First sentence when a numbered clause is "Title. Body", or a short title with no period. */
function headingTitle(body: string): string | undefined {
  const flat = body.replace(/\s+/gu, " ").trim();
  if (!flat) return undefined;
  const sentence = /^(.{1,60}?)\.\s+\S/u.exec(flat);
  const titled = sentence?.[1]?.trim();
  if (titled) return titled;
  if (flat.length <= SNIPPET_LIMIT && !/[.!?]/u.test(flat)) return flat;
  return undefined;
}

function quoteSnippet(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= SNIPPET_LIMIT) return `"${flat}"`;
  let end = SNIPPET_LIMIT;
  const cut = flat[end] ?? "";
  const last = flat[end - 1] ?? "";
  if (isWordChar(last) && isWordChar(cut)) {
    const space = flat.lastIndexOf(" ", end);
    if (space >= 40) end = space;
  }
  return `"${flat.slice(0, end)}…"`;
}

function isWordChar(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char);
}

export function conflictText(input: {
  id: string;
  label: string;
  leftAuthor: string;
  rightAuthor: string;
  leftText: string;
  rightText: string;
}): string {
  const left = proposalSentence(input.leftText);
  const right = proposalSentence(input.rightText);
  return `Conflict ${input.id}: both sides edited ${input.label}. ${input.leftAuthor} proposed: ${left} ${input.rightAuthor} proposed: ${right}`;
}

export function formatMergeConflicts(conflicts: readonly MergeConflict[]): string {
  return conflicts.map((conflict) => `Conflict ${conflict.id}: ${conflict.label} (path ${conflict.path})`).join("\n");
}

function proposalSentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "(deletion).";
  return ensureTerminalPunctuation(trimmed);
}

/** Add a period only when the proposal does not already end a sentence. */
function ensureTerminalPunctuation(text: string): string {
  const withoutClosers = text.replace(/["')\]]+$/u, "");
  if (withoutClosers.endsWith("...") || /[.!?…]$/u.test(withoutClosers)) return text;
  return `${text}.`;
}

function materializeConflicts(
  rows: readonly Row[],
  insertPlans: Map<string | null, InsertPlan[]>,
  left: SideView,
  right: SideView,
  comments: readonly CommentModel[],
): MergeConflict[] {
  const conflicts: MergeConflict[] = [];
  for (const row of rows) {
    if (row.status !== "conflict" || !row.conflictId) continue;
    const comment = comments.find((item) => item.text.startsWith(`Conflict ${row.conflictId}:`));
    const record: MergeConflict = {
      id: row.conflictId,
      path: row.base.path,
      label: clauseConflictLabel(row.base),
      baseText: row.base.text,
      leftText: left.deleted.has(row.base.id) ? "" : (left.byBase.get(row.base.id)?.text ?? ""),
      rightText: right.deleted.has(row.base.id) ? "" : (right.byBase.get(row.base.id)?.text ?? ""),
      leftDeleted: left.deleted.has(row.base.id),
      rightDeleted: right.deleted.has(row.base.id),
      commentId: comment?.id ?? "",
    };
    if (row.base.paraId) record.paraId = row.base.paraId;
    conflicts.push(record);
  }
  for (const plans of insertPlans.values()) {
    for (const plan of plans) {
      if (plan.type !== "conflict") continue;
      const comment = comments.find((item) => item.text.startsWith(`Conflict ${plan.conflictId}:`));
      conflicts.push({
        id: plan.conflictId,
        path: plan.left.path,
        label: clauseConflictLabel(plan.left),
        baseText: "",
        leftText: plan.left.text,
        rightText: plan.right.text,
        leftDeleted: false,
        rightDeleted: false,
        commentId: comment?.id ?? "",
      });
    }
  }
  return conflicts;
}

async function ensureCommentParts(file: DocxFile): Promise<void> {
  const contentTypes = await file.text("[Content_Types].xml");
  const rels = await file.text("word/_rels/document.xml.rels");
  if (!contentTypes || !rels) throw new MergeclauseError("docx is missing package relationships", 3, "invalid");
  let types = contentTypes;
  types = ensureContentOverride(types, "/word/comments.xml", CONTENT_TYPES.comments);
  types = ensureContentOverride(types, "/word/commentsExtended.xml", CONTENT_TYPES.commentsExtended);
  types = ensureContentOverride(types, "/word/commentsIds.xml", CONTENT_TYPES.commentsIds);
  types = ensureContentOverride(types, "/word/commentsExtensible.xml", CONTENT_TYPES.commentsExtensible);
  types = ensureContentOverride(types, "/word/people.xml", CONTENT_TYPES.people);
  let relationships = rels;
  relationships = ensureRelationship(relationships, REL_TYPES.comments, "comments.xml");
  relationships = ensureRelationship(relationships, REL_TYPES.commentsExtended, "commentsExtended.xml");
  relationships = ensureRelationship(relationships, REL_TYPES.commentsIds, "commentsIds.xml");
  relationships = ensureRelationship(relationships, REL_TYPES.commentsExtensible, "commentsExtensible.xml");
  relationships = ensureRelationship(relationships, REL_TYPES.people, "people.xml");
  file.setText("[Content_Types].xml", types);
  file.setText("word/_rels/document.xml.rels", relationships);
  const styles = await file.text("word/styles.xml");
  if (styles) file.setText("word/styles.xml", ensureCommentStyles(styles));
}

export function conflictsExitCode(result: MergeResult): number {
  return result.conflicts.length > 0 ? 2 : 0;
}
