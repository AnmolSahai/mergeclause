import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { alignClauses } from "../diff/align.js";
import type { Clause, CommentModel, ResolutionChoice } from "../ast/schema.js";
import { canonicalCompareText } from "../ast/text.js";
import { MergeclauseError } from "../errors.js";
import { PRODUCT_TITLE } from "../product.js";
import { parseDocx, type ParsedDocx } from "../parsers/docx-parser.js";
import { DocxFile } from "../ooxml/docx-file.js";
import { addCommentAnchors } from "../ooxml/paragraphs.js";
import { CONTENT_TYPES, REL_TYPES, wordDate } from "../ooxml/xml.js";
import { ensureContentOverride, ensureRelationship } from "../ooxml/xml.js";
import {
  ensureCommentStyles,
  mergeCommentModels,
  renderCommentsExtendedXml,
  renderCommentsExtensibleXml,
  renderCommentsIdsXml,
  renderCommentsXml,
  renderPeopleXml,
  type CommentDraft,
} from "./comments.js";
import { insertedParagraph, revisionRuns, rewriteDocument, wrapAnchors, type ParagraphPiece } from "./ooxml-writer.js";
import { rewriteParagraphText } from "./run-edit.js";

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

type RowStatus = "unchanged" | "left" | "right" | "both-same" | "deleted-left" | "deleted-right" | "deleted-both" | "conflict";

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
  await mkdir(dirname(options.outPath), { recursive: true });
  await writeFile(options.outPath, result.docx);
  const conflictsPath = options.conflictsPath ?? "conflicts.json";
  await mkdir(dirname(conflictsPath), { recursive: true });
  await writeFile(conflictsPath, `${JSON.stringify({ conflicts: result.conflicts }, null, 2)}\n`);
  return result;
}

export async function mergeDocuments(input: MergeInput): Promise<MergeResult> {
  const leftAuthor = input.leftAuthor ?? "Left";
  const rightAuthor = input.rightAuthor ?? "Right";
  const date = wordDate(input.date ?? new Date().toISOString());
  const leftView = mapSide(input.base.ast.clauses, input.left.ast.clauses);
  const rightView = mapSide(input.base.ast.clauses, input.right.ast.clauses);
  const rows = input.base.ast.clauses.map((clause) => classifyRow(clause, leftView, rightView));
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
  applyResolutions(rows, insertPlans, input.resolutions ?? {});

  const extras: CommentDraft[] = [];
  for (const row of rows) {
    if (row.status !== "conflict" || !row.conflictId) continue;
    extras.push(conflictDraft(row, leftView, rightView, leftAuthor, rightAuthor, date));
  }
  for (const plans of insertPlans.values()) {
    for (const plan of plans) {
      if (plan.type !== "conflict") continue;
      extras.push({
        author: PRODUCT_TITLE,
        date,
        anchorParaId: plan.paraId,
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
  const newCommentsByPara = new Map<string, string[]>();
  for (const comment of mergedComments.comments) {
    if (baseCommentIds.has(comment.id) || !comment.anchorParaId) continue;
    const list = newCommentsByPara.get(comment.anchorParaId) ?? [];
    list.push(comment.id);
    newCommentsByPara.set(comment.anchorParaId, list);
  }

  const pieces: ParagraphPiece[] = [];
  const untouchedParaIds: string[] = [];
  const leading = insertPlans.get(null) ?? [];
  for (const plan of leading) {
    pieces.push(renderInsert(plan, leftAuthor, rightAuthor, date, usedParaIds, newCommentsByPara));
  }
  for (const row of rows) {
    const paraId = row.base.paraId;
    const extraIds = paraId ? (newCommentsByPara.get(paraId) ?? []) : [];
    const piece = renderRow(row, leftView, rightView, leftAuthor, rightAuthor, date, extraIds);
    pieces.push({ anchor: row.base.index, ...piece });
    if (piece.frozen && paraId) untouchedParaIds.push(paraId);
    for (const plan of insertPlans.get(row.base.id) ?? []) {
      const rendered = renderInsert(plan, leftAuthor, rightAuthor, date, usedParaIds, newCommentsByPara);
      pieces.push({ ...rendered, anchor: row.base.index });
    }
  }

  const documentXml = await input.base.file.text("word/document.xml");
  if (!documentXml) throw new MergeclauseError("base docx is missing word/document.xml", 3, "invalid");
  const rewritten = rewriteDocument(documentXml, pieces);
  const file = await DocxFile.fromBuffer(await input.base.file.toBuffer());
  file.setText("word/document.xml", rewritten.documentXml);
  if (mergedComments.comments.length > 0) {
    file.setText("word/comments.xml", renderCommentsXml(mergedComments.comments));
    file.setText("word/commentsExtended.xml", renderCommentsExtendedXml(mergedComments.comments));
    file.setText("word/commentsIds.xml", renderCommentsIdsXml(mergedComments.comments));
    file.setText("word/commentsExtensible.xml", renderCommentsExtensibleXml(mergedComments.comments));
    file.setText("word/people.xml", renderPeopleXml(mergedComments.people));
    await ensureCommentParts(file);
  }
  await file.assertWellFormed();
  const conflicts = materializeConflicts(rows, insertPlans, leftView, rightView, mergedComments.comments);
  return {
    docx: await file.toBuffer(),
    conflicts,
    untouchedParaIds,
    revisionIds: rewritten.revisionIds,
    revisionIdsMonotonic: rewritten.monotonic,
    commentIds: mergedComments.comments.map((comment) => comment.id),
  };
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
  const leftBody = leftDeleted ? null : canonicalCompareText(left.byBase.get(base.id)?.body ?? base.body);
  const rightBody = rightDeleted ? null : canonicalCompareText(right.byBase.get(base.id)?.body ?? base.body);
  const baseBody = canonicalCompareText(base.body);
  const leftChanged = leftDeleted || leftBody !== baseBody;
  const rightChanged = rightDeleted || rightBody !== baseBody;
  let status: RowStatus;
  if (!leftChanged && !rightChanged) status = "unchanged";
  else if (leftChanged && !rightChanged) status = leftDeleted ? "deleted-left" : "left";
  else if (!leftChanged && rightChanged) status = rightDeleted ? "deleted-right" : "right";
  else if (leftDeleted && rightDeleted) status = "deleted-both";
  else if (leftBody !== null && leftBody === rightBody) status = "both-same";
  else status = "conflict";
  return { base, status, leftDeleted, rightDeleted };
}

function planInserts(left: SideView, right: SideView, anchor: string | null): InsertPlan[] {
  const leftIns = left.inserts.filter((item) => item.afterBaseId === anchor).map((item) => item.clause);
  const rightIns = right.inserts.filter((item) => item.afterBaseId === anchor).map((item) => item.clause);
  if (leftIns.length === 0 && rightIns.length === 0) return [];
  return alignClauses(leftIns, rightIns).map((alignment) => {
    if (alignment.left && alignment.right) {
      const same = canonicalCompareText(alignment.left.body) === canonicalCompareText(alignment.right.body);
      if (same) return { type: "insert", clause: alignment.left, author: "left" } as InsertPlan;
      return { type: "conflict", left: alignment.left, right: alignment.right, conflictId: "", paraId: "" };
    }
    if (alignment.left) return { type: "insert", clause: alignment.left, author: "left" };
    return { type: "insert", clause: alignment.right!, author: "right" };
  });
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
): { xml: string; frozen: boolean } {
  const original = row.base.rawXml;
  if (!original) throw new MergeclauseError(`base clause ${row.base.path} has no source XML`, 3, "invalid");
  if (row.status === "unchanged" && extraCommentIds.length === 0) return { xml: original, frozen: true };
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
  commentsByPara: Map<string, string[]>,
): ParagraphPiece {
  const paraId = allocateParaId(usedParaIds);
  if (plan.type === "conflict") {
    const ids = commentsByPara.get(plan.paraId) ?? [];
    const inner = wrapAnchors(revisionRuns([{ op: "equal", text: " " }], PRODUCT_TITLE, date), ids);
    return { anchor: "lead", xml: insertedParagraph(plan.paraId, inner), frozen: false };
  }
  const author = plan.author === "left" ? leftAuthor : rightAuthor;
  const anchorIds = plan.clause.paraId ? (commentsByPara.get(plan.clause.paraId) ?? []) : [];
  const inner = wrapAnchors(revisionRuns([{ op: "insert", text: plan.clause.text }], author, date), anchorIds);
  if (plan.clause.paraId) commentsByPara.set(paraId, anchorIds);
  return { anchor: "lead", xml: insertedParagraph(paraId, inner), frozen: false };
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
