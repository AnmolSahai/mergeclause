import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Clause } from "../ast/schema.js";
import { DocxFile } from "../ooxml/docx-file.js";
import { extractParagraphPlainText, sliceParagraphs } from "../ooxml/paragraphs.js";
import { attrValue, parseFragment, type XmlElement, type XmlNode } from "../ooxml/xml-tree.js";
import { parseDocx } from "../parsers/docx-parser.js";
import { alignClauses } from "../diff/align.js";
import { planSentenceMerge } from "./sentence-merge.js";

export type RevisionType =
  | "ins"
  | "del"
  | "moveFrom"
  | "moveTo"
  | "paragraphMarkIns"
  | "paragraphMarkDel"
  | "rowIns"
  | "rowDel";

export interface RevisionRecord {
  id: string;
  type: RevisionType;
  author: string;
  date?: string;
  dateUtc?: string;
  part: string;
  paraId?: string;
  text: string;
}

export interface RevisionReport {
  counts: Record<string, number>;
  revisions: RevisionRecord[];
}

export interface TraceIssue {
  paraId?: string;
  text: string;
  reason: string;
}

type ReviseMode = "accept" | "reject";

interface ReviseContext {
  mode: ReviseMode;
  author?: string;
  restore: boolean;
  stack: string[];
}

const CONTENT_REVISION = new Set(["w:ins", "w:del", "w:moveFrom", "w:moveTo"]);

export function listRevisionsInXml(xml: string, part: string): RevisionRecord[] {
  const records: RevisionRecord[] = [];
  walkRevisions(parseFragment(xml), { part, records, stack: [] });
  return records;
}

export async function listRevisionReport(path: string): Promise<RevisionReport> {
  return listRevisionReportFile(await DocxFile.open(path));
}

export async function listRevisionReportFile(file: DocxFile): Promise<RevisionReport> {
  const revisions: RevisionRecord[] = [];
  for (const part of await file.xmlParts()) {
    if (!/<w:(?:ins|del|moveFrom|moveTo)\b/.test(part.xml)) continue;
    revisions.push(...listRevisionsInXml(part.xml, part.path));
  }
  const counts: Record<string, number> = { total: revisions.length };
  for (const revision of revisions) counts[revision.type] = (counts[revision.type] ?? 0) + 1;
  return { counts, revisions };
}

export function plainTextFromXml(xml: string, mode: "accepted" | "rejected"): string {
  const view = mode === "accepted" ? transformXml(xml, "accept") : transformXml(xml, "reject");
  return sliceParagraphs(view)
    .map((paragraph) => extractParagraphPlainText(paragraph.xml).accepted)
    .join("\n");
}

export async function plainDocumentText(path: string, mode: "accepted" | "rejected"): Promise<string> {
  const file = await DocxFile.open(path);
  return plainTextFromXml((await file.text("word/document.xml")) ?? "", mode);
}

export async function reviseFile(file: DocxFile, mode: ReviseMode, author?: string): Promise<void> {
  for (const part of await file.xmlParts()) {
    if (!/<w:(?:ins|del|moveFrom|moveTo)\b/.test(part.xml)) continue;
    file.setText(part.path, transformXml(part.xml, mode, author));
  }
}

export async function writeRevisedCopy(path: string, outPath: string, mode: ReviseMode, author?: string): Promise<void> {
  const file = await DocxFile.open(path);
  await reviseFile(file, mode, author);
  await mkdir(dirname(outPath), { recursive: true });
  await file.write(outPath);
}


export function transformXml(xml: string, mode: ReviseMode, author?: string): string {
  return transformNodes(parseFragment(xml), { mode, restore: false, stack: [], ...(author ? { author } : {}) });
}

export async function traceFiles(basePath: string, leftPath: string, rightPath: string, mergedPath: string): Promise<TraceIssue[]> {
  const [base, left, right, merged] = await Promise.all([
    parseDocx(basePath),
    parseDocx(leftPath),
    parseDocx(rightPath),
    parseDocx(mergedPath),
  ]);
  return traceClauses(base.ast.clauses, left.ast.clauses, right.ast.clauses, merged.ast.clauses);
}

export function traceClauses(
  base: readonly Clause[],
  left: readonly Clause[],
  right: readonly Clause[],
  merged: readonly Clause[],
): TraceIssue[] {
  const leftOf = alignedSide(base, left);
  const rightOf = alignedSide(base, right);
  const baseByPara = new Map<string, Clause[]>();
  const predictionsWithoutId = new Set<string>();
  for (const clause of base) {
    if (!clause.paraId) {
      predictionsWithoutId.add(predictText(clause.text, leftOf.get(clause.id), rightOf.get(clause.id)));
      continue;
    }
    const list = baseByPara.get(clause.paraId) ?? [];
    list.push(clause);
    baseByPara.set(clause.paraId, list);
  }
  const paraCursor = new Map<string, number>();
  const issues: TraceIssue[] = [];
  for (const clause of merged) {
    let anchor: Clause | undefined;
    if (clause.paraId) {
      const matches = baseByPara.get(clause.paraId) ?? [];
      const cursor = paraCursor.get(clause.paraId) ?? 0;
      anchor = matches[cursor];
      if (anchor) paraCursor.set(clause.paraId, cursor + 1);
    }
    const text = clause.text;
    if (!anchor) {
      if (!clause.paraId && predictionsWithoutId.has(text)) continue;
      const known = left.some((item) => item.text === text) || right.some((item) => item.text === text);
      if (!known && text.length > 0) {
        issues.push({ ...(clause.paraId ? { paraId: clause.paraId } : {}), text, reason: "inserted text is not in left or right" });
      }
      continue;
    }
    const predicted = predictText(anchor.text, leftOf.get(anchor.id), rightOf.get(anchor.id));
    if (text !== predicted) {
      issues.push({
        ...(clause.paraId ? { paraId: clause.paraId } : {}),
        text,
        reason: "accepted text is not base, either side, or a non-overlapping sentence merge",
      });
    }
  }
  return issues;
}

function alignedSide(base: readonly Clause[], side: readonly Clause[]): Map<string, Clause> {
  const map = new Map<string, Clause>();
  for (const alignment of alignClauses(base, side)) {
    if (alignment.left && alignment.right) map.set(alignment.left.id, alignment.right);
  }
  return map;
}

function predictText(base: string, left: Clause | undefined, right: Clause | undefined): string {
  if (!left && !right) return "";
  if (!left && (!right || right.text === base)) return "";
  if (!right && (!left || left.text === base)) return "";
  if (!left || !right) return base;
  if (left.text === right.text) return left.text;
  if (left.text === base) return right.text;
  if (right.text === base) return left.text;
  return planSentenceMerge(base, left.text, right.text, "Left", "Right").predicted;
}

function walkRevisions(
  nodes: readonly XmlNode[],
  ctx: { part: string; records: RevisionRecord[]; stack: string[]; paraId?: string },
): void {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    const paraId = node.name === "w:p" ? (attrValue(node.attrs, "w14:paraId") ?? ctx.paraId) : ctx.paraId;
    if (CONTENT_REVISION.has(node.name)) {
      const record: RevisionRecord = {
        id: attrValue(node.attrs, "w:id") ?? "",
        type: revisionType(node.name, ctx.stack),
        author: attrValue(node.attrs, "w:author") ?? "",
        part: ctx.part,
        text: revisionText(node),
      };
      const date = attrValue(node.attrs, "w:date");
      const dateUtc = attrValue(node.attrs, "w16du:dateUtc");
      if (date) record.date = date;
      if (dateUtc) record.dateUtc = dateUtc;
      if (paraId) record.paraId = paraId;
      ctx.records.push(record);
    }
    walkRevisions(node.children, { ...ctx, stack: [...ctx.stack, node.name], ...(paraId ? { paraId } : {}) });
  }
}

function revisionType(name: string, stack: readonly string[]): RevisionType {
  if (stack.includes("w:trPr") && (name === "w:ins" || name === "w:del")) return name === "w:ins" ? "rowIns" : "rowDel";
  if (stack.includes("w:pPr") && (name === "w:ins" || name === "w:del")) {
    return name === "w:ins" ? "paragraphMarkIns" : "paragraphMarkDel";
  }
  switch (name) {
    case "w:ins":
      return "ins";
    case "w:del":
      return "del";
    case "w:moveFrom":
      return "moveFrom";
    case "w:moveTo":
      return "moveTo";
    default:
      return "ins";
  }
}

function revisionText(node: XmlElement): string {
  let text = "";
  const visit = (current: XmlNode, skipNested: boolean): void => {
    if (current.type === "text") return;
    if (current.type !== "element") return;
    if (skipNested && current !== node && CONTENT_REVISION.has(current.name)) return;
    if (current.name === "w:t" || current.name === "w:delText") {
      text += current.children.map((child) => (child.type === "text" ? child.text : "")).join("");
      return;
    }
    for (const child of current.children) visit(child, true);
  };
  visit(node, false);
  return text;
}

function transformNodes(nodes: readonly XmlNode[], ctx: ReviseContext): string {
  let out = "";
  for (const node of nodes) out += transformNode(node, ctx);
  return out;
}

function transformNode(node: XmlNode, ctx: ReviseContext): string {
  if (node.type !== "element") return node.raw;
  if (CONTENT_REVISION.has(node.name) && matchesAuthor(node, ctx.author)) {
    if (node.selfClosing && (ctx.stack.includes("w:pPr") || ctx.stack.includes("w:trPr"))) return "";
    if (node.name === "w:ins" || node.name === "w:moveTo") {
      return ctx.mode === "accept" ? transformNodes(node.children, ctx) : "";
    }
    return ctx.mode === "accept" ? "" : transformNodes(node.children, { ...ctx, restore: true });
  }
  if (node.name === "w:delText" && ctx.restore) {
    const inner = transformNodes(node.children, { ...ctx, stack: [...ctx.stack, node.name] });
    return `<w:t${node.attrs}>${inner}</w:t>`;
  }
  if (node.name === "w:p") return transformParagraph(node, ctx);
  if (node.name === "w:tr") return transformRow(node, ctx);
  if (!containsRevision(node.raw)) return node.raw;
  const inner = transformNodes(node.children, { ...ctx, stack: [...ctx.stack, node.name] });
  if (node.selfClosing) return node.raw;
  if (inner === node.innerRaw) return node.raw;
  return `<${node.name}${node.attrs}>${inner}</${node.name}>`;
}

function transformParagraph(node: XmlElement, ctx: ReviseContext): string {
  const mark = nestedMark(node, "w:pPr");
  const drop = Boolean(mark && matchesAuthor(mark, ctx.author) && ((ctx.mode === "accept" && mark.name === "w:del") || (ctx.mode === "reject" && mark.name === "w:ins")));
  const inner = transformNodes(node.children, { ...ctx, stack: [...ctx.stack, node.name] });
  const rebuilt = `<w:p${node.attrs}>${inner}</w:p>`;
  if (drop && extractParagraphPlainText(rebuilt).accepted.length === 0 && !/<w:drawing\b|<w:pict\b|<w:object\b/.test(rebuilt)) {
    return "";
  }
  return inner === node.innerRaw ? node.raw : rebuilt;
}

function transformRow(node: XmlElement, ctx: ReviseContext): string {
  const mark = nestedMark(node, "w:trPr");
  const drop = Boolean(mark && matchesAuthor(mark, ctx.author) && ((ctx.mode === "accept" && mark.name === "w:del") || (ctx.mode === "reject" && mark.name === "w:ins")));
  if (drop) return "";
  if (!containsRevision(node.raw)) return node.raw;
  const inner = transformNodes(node.children, { ...ctx, stack: [...ctx.stack, node.name] });
  if (inner === node.innerRaw) return node.raw;
  return `<w:tr${node.attrs}>${inner}</w:tr>`;
}

function nestedMark(node: XmlElement, prop: "w:pPr" | "w:trPr"): XmlElement | undefined {
  const props = node.children.find((child) => child.type === "element" && child.name === prop);
  if (!props || props.type !== "element") return undefined;
  const scope =
    prop === "w:pPr" ? props.children.find((child) => child.type === "element" && child.name === "w:rPr") : props;
  if (!scope || scope.type !== "element") return undefined;
  const mark = scope.children.find((child) => child.type === "element" && (child.name === "w:ins" || child.name === "w:del"));
  return mark?.type === "element" ? mark : undefined;
}

function matchesAuthor(node: XmlElement, author: string | undefined): boolean {
  if (!author) return true;
  return attrValue(node.attrs, "w:author") === author;
}

function containsRevision(xml: string): boolean {
  return /<w:(?:ins|del|moveFrom|moveTo|delText)\b/.test(xml);
}
