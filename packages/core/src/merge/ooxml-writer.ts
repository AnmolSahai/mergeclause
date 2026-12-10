import type { TextHunk } from "../diff/token-diff.js";
import { MergeclauseError } from "../errors.js";
import { commentEnds, commentStarts, spliceParagraphs, textRun } from "../ooxml/paragraphs.js";
import { collectRevisionIds, stampRevisionIds } from "../ooxml/revision-ids.js";
import { escapeAttr } from "../ooxml/xml.js";

export interface ParagraphPiece {
  anchor: number | "lead";
  xml: string;
  frozen: boolean;
}

export function revisionRuns(hunks: readonly TextHunk[], author: string, date: string): string {
  let xml = "";
  for (const hunk of hunks) {
    if (!hunk.text) continue;
    switch (hunk.op) {
      case "equal":
        xml += textRun(hunk.text, false);
        break;
      case "delete":
        xml += `<w:del w:id="__REV__" w:author="${escapeAttr(author)}" w:date="${escapeAttr(date)}">${textRun(hunk.text, true)}</w:del>`;
        break;
      case "insert":
        xml += `<w:ins w:id="__REV__" w:author="${escapeAttr(author)}" w:date="${escapeAttr(date)}">${textRun(hunk.text, false)}</w:ins>`;
        break;
      default: {
        const neverOp: never = hunk.op;
        throw new MergeclauseError(`unknown diff op ${neverOp}`, 3, "invalid");
      }
    }
  }
  return xml;
}

export function wrapAnchors(innerXml: string, commentIds: readonly string[]): string {
  if (commentIds.length === 0) return innerXml;
  return `${commentStarts(commentIds)}${innerXml}${commentEnds(commentIds)}`;
}

export function insertedParagraph(paraId: string, innerXml: string, mark?: { author: string; date: string }): string {
  const revision = mark
    ? `<w:rPr><w:ins w:id="__REV__" w:author="${escapeAttr(mark.author)}" w:date="${escapeAttr(mark.date)}"/></w:rPr>`
    : "";
  return `<w:p w14:paraId="${escapeAttr(paraId)}" w14:textId="${escapeAttr(paraId)}"><w:pPr><w:pStyle w:val="Normal"/>${revision}</w:pPr>${innerXml}</w:p>`;
}

export function rewriteDocument(documentXml: string, pieces: readonly ParagraphPiece[]): {
  documentXml: string;
  revisionIds: number[];
  monotonic: boolean;
} {
  const stamped = stampRevisionIds(pieces.map((piece) => ({ xml: piece.xml, frozen: piece.frozen })));
  const stampedPieces = pieces.map((piece, index) => ({ ...piece, xml: stamped.xmls[index] ?? piece.xml }));
  const leading = stampedPieces
    .filter((piece) => piece.anchor === "lead")
    .map((piece) => piece.xml)
    .join("");
  const replacements = new Map<number, string>();
  for (const piece of stampedPieces) {
    if (piece.anchor === "lead") continue;
    replacements.set(piece.anchor, (replacements.get(piece.anchor) ?? "") + piece.xml);
  }
  const rewritten = spliceParagraphs(documentXml, replacements, leading);
  const revisionIds = collectRevisionIds(rewritten);
  if (new Set(revisionIds).size !== revisionIds.length) {
    throw new MergeclauseError("merge produced duplicate w:ins/w:del ids", 3, "invalid");
  }
  return { documentXml: rewritten, revisionIds, monotonic: stamped.monotonic && isMonotonic(revisionIds) };
}

function isMonotonic(ids: readonly number[]): boolean {
  for (let index = 1; index < ids.length; index += 1) {
    if ((ids[index] ?? 0) <= (ids[index - 1] ?? 0)) return false;
  }
  return true;
}
