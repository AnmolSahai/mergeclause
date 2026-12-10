import { MergeclauseError } from "../errors.js";
import { escapeAttr, escapeXml } from "./xml.js";

export interface ParaSlice {
  index: number;
  start: number;
  end: number;
  xml: string;
  paraId?: string;
}

const OPEN_P = /<w:p(?=[\s>/])/g;

export type ParagraphSlot = "body" | "table" | "sdt" | "customXml";

/** Structural slot of each paragraph, in the same order as sliceParagraphs. */
export function paragraphSlots(xml: string): ParagraphSlot[] {
  const slots: ParagraphSlot[] = [];
  const stack: ParagraphSlot[] = [];
  const tokens = xml.match(/<!--[\s\S]*?-->|<\/[A-Za-z0-9:]+>|<[^>]+>/g) ?? [];
  const openers: Record<string, ParagraphSlot> = { "w:tbl": "table", "w:sdt": "sdt", "w:customXml": "customXml" };
  for (const token of tokens) {
    if (token.startsWith("<!--")) continue;
    const name = /^<\/?([A-Za-z0-9:]+)/.exec(token)?.[1];
    if (!name) continue;
    const closing = token.startsWith("</");
    const selfClosing = /\/>\s*$/.test(token);
    if (closing) {
      const slot = openers[name];
      if (slot) {
        const index = stack.lastIndexOf(slot);
        if (index >= 0) stack.splice(index, 1);
      }
      continue;
    }
    if (name === "w:p" && !selfClosing) {
      if (stack.includes("table")) slots.push("table");
      else if (stack.includes("customXml")) slots.push("customXml");
      else if (stack.includes("sdt")) slots.push("sdt");
      else slots.push("body");
    }
    if (!selfClosing && openers[name]) stack.push(openers[name]);
  }
  return slots;
}

export function sliceParagraphs(xml: string): ParaSlice[] {
  const slices: ParaSlice[] = [];
  OPEN_P.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = OPEN_P.exec(xml))) {
    const start = match.index;
    const end = elementEnd(xml, start);
    if (end < 0) break;
    const outer = xml.slice(start, end);
    const paraId = /w14:paraId="([^"]+)"/.exec(outer)?.[1];
    const slice: ParaSlice = { index: slices.length, start, end, xml: outer };
    if (paraId) slice.paraId = paraId;
    slices.push(slice);
    OPEN_P.lastIndex = end;
  }
  return slices;
}

function elementEnd(xml: string, start: number): number {
  const openEnd = xml.indexOf(">", start);
  if (openEnd < 0) return -1;
  if (xml[openEnd - 1] === "/") return openEnd + 1;
  const re = /<w:p(?=[\s>/])|<\/w:p>/g;
  re.lastIndex = openEnd + 1;
  let depth = 1;
  let nested: RegExpExecArray | null;
  while ((nested = re.exec(xml))) {
    if (nested[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) return nested.index + nested[0].length;
      continue;
    }
    const gt = xml.indexOf(">", nested.index);
    if (gt > 0 && xml[gt - 1] === "/") continue;
    depth += 1;
  }
  return -1;
}

export function spliceParagraphs(documentXml: string, replacements: Map<number, string>, leadingXml = ""): string {
  const slices = sliceParagraphs(documentXml);
  let out = "";
  let cursor = 0;
  for (const slice of slices) {
    out += documentXml.slice(cursor, slice.start);
    if (slice.index === 0 && leadingXml) out += leadingXml;
    out += replacements.get(slice.index) ?? slice.xml;
    cursor = slice.end;
  }
  out += documentXml.slice(cursor);
  return out;
}

export interface SplitParagraph {
  open: string;
  pPr: string;
  inner: string;
}

export function splitParagraph(xml: string): SplitParagraph {
  const openEnd = xml.indexOf(">");
  if (openEnd < 0 || !xml.endsWith("</w:p>")) {
    throw new MergeclauseError("malformed w:p element", 3, "invalid");
  }
  const open = xml.slice(0, openEnd + 1);
  const rest = xml.slice(openEnd + 1, xml.length - "</w:p>".length);
  const pPr = leadingPPr(rest);
  return { open, pPr, inner: rest.slice(pPr.length) };
}

function leadingPPr(rest: string): string {
  const paired = /^(\s*<w:pPr(?=[\s>/])[\s\S]*?<\/w:pPr>)/.exec(rest);
  if (paired?.[1]) return paired[1];
  const empty = /^(\s*<w:pPr\b[^>]*\/>)/.exec(rest);
  return empty?.[1] ?? "";
}

export function replaceParagraphBody(originalXml: string, innerXml: string): string {
  const { open, pPr } = splitParagraph(originalXml);
  return `${open}${pPr}${innerXml}</w:p>`;
}

export function commentStarts(ids: readonly string[]): string {
  return ids.map((id) => `<w:commentRangeStart w:id="${escapeAttr(id)}"/>`).join("");
}

export function commentEnds(ids: readonly string[]): string {
  return ids
    .map(
      (id) =>
        `<w:commentRangeEnd w:id="${escapeAttr(id)}"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${escapeAttr(id)}"/></w:r>`,
    )
    .join("");
}

export function addCommentAnchors(originalXml: string, commentIds: readonly string[]): string {
  if (commentIds.length === 0) return originalXml;
  const { open, pPr, inner } = splitParagraph(originalXml);
  return `${open}${pPr}${commentStarts(commentIds)}${inner}${commentEnds(commentIds)}</w:p>`;
}

export function textRun(text: string, deleted: boolean): string {
  if (!text) return "";
  const tag = deleted ? "w:delText" : "w:t";
  return `<w:r><${tag} xml:space="preserve">${escapeXml(text)}</${tag}></w:r>`;
}

export function commentAnchorIds(paragraphXml: string): string[] {
  return [...paragraphXml.matchAll(/<w:commentRangeStart\b[^>]*\bw:id="([^"]+)"/g)].map((match) => match[1] ?? "");
}

const TAG_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>|[^<]+/g;

export function extractParagraphPlainText(xml: string): { accepted: string; hasTrackedChanges: boolean } {
  const tokens = xml.match(TAG_RE) ?? [];
  const stack: string[] = [];
  let accepted = "";
  let hasTrackedChanges = false;
  for (const token of tokens) {
    if (!token.startsWith("<")) {
      const inText = stack.includes("w:t") || stack.includes("w:delText");
      if (inText && !stack.includes("w:del") && !stack.includes("w:moveFrom")) accepted += decodeXmlLocal(token);
      continue;
    }
    if (token.startsWith("<!--") || token.startsWith("<![")) continue;
    if (token.startsWith("</")) {
      const name = /^<\/([A-Za-z0-9:]+)/.exec(token)?.[1];
      if (!name) continue;
      const idx = stack.lastIndexOf(name);
      if (idx >= 0) stack.splice(idx, 1);
      continue;
    }
    const name = /^<([A-Za-z0-9:]+)/.exec(token)?.[1];
    if (!name) continue;
    if (name === "w:ins" || name === "w:del" || name === "w:moveFrom" || name === "w:moveTo") hasTrackedChanges = true;
    const selfClosing = /\/>\s*$/.test(token);
    const movedAway = stack.includes("w:moveFrom");
    if ((name === "w:tab" || name === "w:br" || name === "w:cr") && !stack.includes("w:del") && !movedAway) {
      accepted += name === "w:tab" ? "\t" : "\n";
    }
    if (!selfClosing) stack.push(name);
  }
  return { accepted, hasTrackedChanges };
}

function decodeXmlLocal(input: string): string {
  return input.replace(/&(#[0-9]+|#x[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (entity) => {
    switch (entity) {
      case "&amp;":
        return "&";
      case "&lt;":
        return "<";
      case "&gt;":
        return ">";
      case "&quot;":
        return "\"";
      case "&apos;":
        return "'";
      default: {
        if (entity.startsWith("&#x") || entity.startsWith("&#X")) {
          return String.fromCodePoint(Number.parseInt(entity.slice(3, -1), 16));
        }
        return String.fromCodePoint(Number.parseInt(entity.slice(2, -1), 10));
      }
    }
  });
}
