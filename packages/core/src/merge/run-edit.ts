import { escapeAttr, escapeXml } from "../ooxml/xml.js";
import { extractParagraphPlainText, splitParagraph } from "../ooxml/paragraphs.js";
import { attrValue, parseFragment, type XmlElement, type XmlNode } from "../ooxml/xml-tree.js";
import { diffText } from "../diff/token-diff.js";
import type { AttributedHunk } from "./sentence-merge.js";

const SKIP_ACCEPTED = new Set([
  "w:del",
  "w:moveFrom",
  "w:rPr",
  "w:pPr",
  "w:sdtPr",
  "w:instrText",
  "w:drawing",
  "w:pict",
  "w:object",
  "w:fldChar",
  "w:commentRangeStart",
  "w:commentRangeEnd",
  "w:commentReference",
  "w:bookmarkStart",
  "w:bookmarkEnd",
  "w:proofErr",
  "w:permStart",
  "w:permEnd",
]);

const KEEP_RAW = new Set([
  ...SKIP_ACCEPTED,
  "w:tab",
  "w:br",
  "w:cr",
  "w:sym",
  "w:separator",
  "w:continuationSeparator",
  "w:footnoteRef",
  "w:endnoteRef",
  "w:footnoteReference",
  "w:endnoteReference",
  "w:ptab",
  "w:softHyphen",
  "w:noBreakHyphen",
  "w:lastRenderedPageBreak",
  "w:annotationRef",
]);

export interface ParagraphEdit {
  xml: string;
  warnings: string[];
}

/**
 * Apply a text edit inside the paragraph's existing runs. Untouched runs stay
 * byte-identical, including rsid, proofErr, and bookmarks that sit between them.
 * Existing w:ins and w:del stay in place, with their authors and dates, when the
 * accepted text around them is unchanged. Tabs and breaks stay elements.
 */
export function rewriteParagraphText(paragraphXml: string, newText: string, author: string, date: string): string {
  const accepted = extractParagraphPlainText(paragraphXml).accepted;
  if (accepted === newText) return paragraphXml;
  if (/<m:oMath\b|<w:altChunk\b|<w:subDoc\b/.test(paragraphXml)) return paragraphXml;
  const hunks = diffText(accepted, newText).map((hunk) => ({
    op: hunk.op,
    text: hunk.text,
    ...(hunk.op === "equal" ? {} : { author }),
  }));
  const applied = applyParagraphHunks(paragraphXml, hunks, author, date);
  if (extractParagraphPlainText(applied.xml).accepted === newText) return applied.xml;
  return coarseTrackedReplacement(paragraphXml, accepted, newText, author, date);
}

/** Whole-paragraph delete plus insert when run mapping cannot place a finer diff. */
function coarseTrackedReplacement(paragraphXml: string, oldText: string, newText: string, author: string, date: string): string {
  const { open, pPr } = splitParagraph(paragraphXml);
  let inner = "";
  if (oldText) {
    inner += deletedWrapper(author, date, `<w:r><w:delText xml:space="preserve">${escapeXml(oldText)}</w:delText></w:r>`);
  }
  if (newText) inner += insertedRun("", newText, author, date);
  let xml = `${open}${pPr}${inner}</w:p>`;
  if (!newText && oldText) xml = withParagraphMark(xml, "del", author, date);
  return xml;
}

export function applyParagraphHunks(
  paragraphXml: string,
  hunks: readonly AttributedHunk[],
  fallbackAuthor: string,
  date: string,
): ParagraphEdit {
  const accepted = extractParagraphPlainText(paragraphXml).accepted;
  if (!hunksCover(accepted, hunks)) {
    return {
      xml: paragraphXml,
      warnings: ["tracked-change diff did not cover the paragraph; left unchanged"],
    };
  }
  const after = hunks.filter((hunk) => hunk.op !== "delete").map((hunk) => hunk.text).join("");
  if (after === accepted && hunks.every((hunk) => hunk.op === "equal")) {
    return { xml: paragraphXml, warnings: [] };
  }
  const warnings: string[] = [];
  if (/<m:oMath\b|<w:altChunk\b|<w:subDoc\b/.test(paragraphXml)) {
    warnings.push("unsupported content (equation, altChunk, or subdocument) was left unchanged");
    return { xml: paragraphXml, warnings };
  }
  let innerXml: string;
  try {
    const split = splitParagraph(paragraphXml);
    const nodes = parseFragment(split.inner);
    const mapped = nodes.map(acceptedText).join("");
    if (mapped !== accepted) {
      return {
        xml: paragraphXml,
        warnings: ["paragraph markup could not be mapped onto its text; left unchanged"],
      };
    }
    const cursor: Cursor = { hunks, index: 0, offset: 0, lastRPr: "", fallbackAuthor, date };
    innerXml = editNodes(nodes, cursor);
    innerXml += flushInserts(cursor, cursor.lastRPr);
    if (cursor.index < cursor.hunks.length || cursor.offset !== 0) {
      return {
        xml: paragraphXml,
        warnings: ["paragraph rewrite did not consume the diff; left unchanged"],
      };
    }
  } catch {
    return { xml: paragraphXml, warnings: ["paragraph rewrite failed; left unchanged"] };
  }
  let xml = replaceInner(paragraphXml, innerXml);
  if (after === "" && accepted !== "") {
    const author = hunks.find((hunk) => hunk.op === "delete")?.author ?? fallbackAuthor;
    xml = withParagraphMark(xml, "del", author, date);
  }
  return { xml, warnings };
}

interface Cursor {
  hunks: readonly AttributedHunk[];
  index: number;
  offset: number;
  lastRPr: string;
  fallbackAuthor: string;
  date: string;
}

function hunksCover(before: string, hunks: readonly AttributedHunk[]): boolean {
  let reconstructed = "";
  for (const hunk of hunks) {
    if (hunk.op !== "insert") reconstructed += hunk.text;
  }
  return reconstructed === before;
}

function acceptedText(node: XmlNode): string {
  if (node.type !== "element") return "";
  if (SKIP_ACCEPTED.has(node.name)) return "";
  if (node.name === "w:tab") return "\t";
  if (node.name === "w:br" || node.name === "w:cr") return "\n";
  if (node.name === "w:t") return node.children.map((child) => (child.type === "text" ? child.text : "")).join("");
  if (node.name === "w:delText") return "";
  return node.children.map(acceptedText).join("");
}

function editNodes(nodes: readonly XmlNode[], cursor: Cursor): string {
  let out = "";
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!node) continue;
    out += editNode(node, cursor);
    if (node.type === "element" && acceptedText(node).length > 0 && cursor.hunks[cursor.index]?.op === "insert") {
      out += flushInserts(cursor, boundaryRPr(node, cursor, nodes, index));
    }
  }
  return out;
}

function boundaryRPr(node: XmlElement, cursor: Cursor, nodes: readonly XmlNode[], index: number): string {
  const own = firstRPr(node) || cursor.lastRPr;
  const hunk = cursor.hunks[cursor.index];
  if (!hunk || continuesWord(acceptedText(node), hunk.text)) return own;
  for (let look = index + 1; look < nodes.length; look += 1) {
    const next = nodes[look];
    if (next?.type !== "element" || acceptedText(next).length === 0) continue;
    return firstRPr(next);
  }
  return own;
}

function continuesWord(before: string, insert: string): boolean {
  const prev = before[before.length - 1] ?? "";
  // A pure suffix ("world" to "worlds") stays on the run it extends.
  // A new word takes the following run's formatting instead of the previous run's bold.
  return /[\p{L}\p{N}]/u.test(prev) && /^[\p{L}\p{N}]+$/u.test(insert);
}

function firstRPr(node: XmlElement): string {
  if (node.name === "w:r") return runProperties(node);
  for (const child of node.children) {
    if (child.type !== "element") continue;
    const found = firstRPr(child);
    if (found) return found;
  }
  return "";
}

function editNode(node: XmlNode, cursor: Cursor): string {
  if (node.type !== "element") return node.raw;
  if (KEEP_RAW.has(node.name) && node.name !== "w:tab" && node.name !== "w:br" && node.name !== "w:cr") return node.raw;
  const visible = acceptedText(node);
  const rPr = node.name === "w:r" ? runProperties(node) : firstRPr(node);
  if (rPr) cursor.lastRPr = rPr;
  if (visible.length > 0) {
    if (canConsumeEqual(cursor, visible)) {
      consume(cursor, visible.length);
      return node.raw;
    }
    if (node.name === "w:r") return editRun(node, cursor);
    if (node.name === "w:t") return editTextNode(node, cursor);
    if (node.name === "w:tab" || node.name === "w:br" || node.name === "w:cr") return editLeaf(node, cursor);
    const inner = editNodes(node.children, cursor);
    if (inner === node.innerRaw) return node.raw;
    return `<${node.name}${node.attrs}>${inner}</${node.name}>`;
  }
  if (node.name === "w:r") return editRun(node, cursor);
  return node.raw;
}

/**
 * A run that is only partly equal has to split. w:del and w:ins are siblings of
 * w:r, never children of it. Equal pieces keep the original run's attributes.
 */
function editRun(node: XmlElement, cursor: Cursor): string {
  const rPr = runProperties(node);
  if (rPr) cursor.lastRPr = rPr;
  let out = "";
  let plain = "";
  const flushPlain = (): void => {
    if (!plain) return;
    out += `<w:r${node.attrs}>${rPr}${plain}</w:r>`;
    plain = "";
  };
  const flushInsertsHere = (): void => {
    while (cursor.hunks[cursor.index]?.op === "insert" && cursor.offset === 0) {
      flushPlain();
      const hunk = cursor.hunks[cursor.index];
      if (!hunk) break;
      out += insertedRun(rPr, hunk.text, hunk.author ?? cursor.fallbackAuthor, cursor.date);
      cursor.index += 1;
    }
  };
  for (const child of node.children) {
    if (child.type === "element" && child.name === "w:rPr") continue;
    if (child.type !== "element") {
      plain += child.raw;
      continue;
    }
    flushInsertsHere();
    if (child.name !== "w:t" && child.name !== "w:tab" && child.name !== "w:br" && child.name !== "w:cr") {
      plain += child.type === "element" ? child.raw : "";
      continue;
    }
    const visible = acceptedText(child);
    let local = 0;
    const text = child.name === "w:t" ? visible : "";
    if (child.name !== "w:t") {
      if (canConsumeEqual(cursor, visible)) {
        consume(cursor, visible.length);
        plain += child.raw;
        continue;
      }
      const hunk = cursor.hunks[cursor.index];
      if (hunk?.op === "delete") {
        flushPlain();
        consume(cursor, visible.length);
        out += deletedWrapper(hunk.author ?? cursor.fallbackAuthor, cursor.date, `<w:r${node.attrs}>${rPr}${child.raw}</w:r>`);
        continue;
      }
      plain += child.raw;
      continue;
    }
    while (local < text.length) {
      const hunk = cursor.hunks[cursor.index];
      if (!hunk) break;
      if (hunk.op === "insert") {
        flushInsertsHere();
        continue;
      }
      const take = Math.min(hunk.text.length - cursor.offset, text.length - local);
      if (take <= 0) break;
      const slice = text.slice(local, local + take);
      const whole = take === text.length && local === 0 && hunk.op === "equal";
      if (hunk.op === "equal") plain += whole ? child.raw : `<w:t xml:space="preserve">${escapeXml(slice)}</w:t>`;
      else {
        flushPlain();
        out += deletedWrapper(
          hunk.author ?? cursor.fallbackAuthor,
          cursor.date,
          `<w:r${node.attrs}>${rPr}<w:delText xml:space="preserve">${escapeXml(slice)}</w:delText></w:r>`,
        );
      }
      local += take;
      consume(cursor, take);
    }
    flushInsertsHere();
  }
  flushInsertsHere();
  flushPlain();
  return out || node.raw;
}

function editTextNode(node: XmlElement, cursor: Cursor): string {
  const text = acceptedText(node);
  let out = "";
  let local = 0;
  while (local < text.length) {
    const hunk = cursor.hunks[cursor.index];
    if (!hunk) break;
    if (hunk.op === "insert") {
      out += insertedRun(cursor.lastRPr, hunk.text, hunk.author ?? cursor.fallbackAuthor, cursor.date);
      cursor.index += 1;
      cursor.offset = 0;
      continue;
    }
    const take = Math.min(hunk.text.length - cursor.offset, text.length - local);
    if (take <= 0) break;
    const slice = text.slice(local, local + take);
    if (hunk.op === "equal" && take === text.length && local === 0) out += node.raw;
    else if (hunk.op === "equal") out += `<w:t xml:space="preserve">${escapeXml(slice)}</w:t>`;
    else {
      out += deletedWrapper(
        hunk.author ?? cursor.fallbackAuthor,
        cursor.date,
        `<w:r>${cursor.lastRPr}<w:delText xml:space="preserve">${escapeXml(slice)}</w:delText></w:r>`,
      );
    }
    local += take;
    consume(cursor, take);
  }
  return out;
}

function editLeaf(node: XmlElement, cursor: Cursor): string {
  const visible = acceptedText(node);
  if (canConsumeEqual(cursor, visible)) {
    consume(cursor, visible.length);
    return node.raw;
  }
  const hunk = cursor.hunks[cursor.index];
  if (hunk?.op === "delete") {
    consume(cursor, visible.length);
    return deletedWrapper(hunk.author ?? cursor.fallbackAuthor, cursor.date, `<w:r>${cursor.lastRPr}${node.raw}</w:r>`);
  }
  return node.raw;
}

function deletedWrapper(author: string, date: string, inner: string): string {
  return `<w:del w:id="__REV__" w:author="${escapeAttr(author)}" w:date="${escapeAttr(date)}">${inner}</w:del>`;
}

function canConsumeEqual(cursor: Cursor, text: string): boolean {
  if (!text) return false;
  const hunk = cursor.hunks[cursor.index];
  if (!hunk || hunk.op !== "equal") return false;
  return hunk.text.slice(cursor.offset).startsWith(text);
}

function consume(cursor: Cursor, count: number): void {
  cursor.offset += count;
  const hunk = cursor.hunks[cursor.index];
  if (hunk && cursor.offset >= hunk.text.length) {
    cursor.index += 1;
    cursor.offset = 0;
  }
}

function flushInserts(cursor: Cursor, rPr: string): string {
  let out = "";
  while (cursor.hunks[cursor.index]?.op === "insert" && cursor.offset === 0) {
    const hunk = cursor.hunks[cursor.index];
    if (!hunk) break;
    out += insertedRun(rPr, hunk.text, hunk.author ?? cursor.fallbackAuthor, cursor.date);
    cursor.index += 1;
  }
  return out;
}

function insertedRun(rPr: string, text: string, author: string, date: string): string {
  return `<w:ins w:id="__REV__" w:author="${escapeAttr(author)}" w:date="${escapeAttr(date)}"><w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:ins>`;
}

function runProperties(node: XmlElement): string {
  const properties = node.children.find((child) => child.type === "element" && child.name === "w:rPr");
  return properties?.type === "element" ? properties.raw : "";
}

function replaceInner(paragraphXml: string, innerXml: string): string {
  const { open, pPr } = splitParagraph(paragraphXml);
  return `${open}${pPr}${innerXml}</w:p>`;
}

export function withParagraphMark(paragraphXml: string, kind: "del" | "ins", author: string, date: string): string {
  const { open, pPr, inner } = splitParagraph(paragraphXml);
  if (new RegExp(`<w:${kind}\\b`).test(pPr)) return paragraphXml;
  const mark = `<w:${kind} w:id="__REV__" w:author="${escapeAttr(author)}" w:date="${escapeAttr(date)}"/>`;
  let next = pPr;
  if (/<w:rPr\b[^>]*\/>/.test(pPr)) next = pPr.replace(/<w:rPr\b([^>]*)\/>/, `<w:rPr$1>${mark}</w:rPr>`);
  else if (/<w:rPr\b/.test(pPr)) next = pPr.replace(/<w:rPr\b([^>]*)>/, `<w:rPr$1>${mark}`);
  else if (pPr.includes("</w:pPr>")) next = pPr.replace("</w:pPr>", `<w:rPr>${mark}</w:rPr></w:pPr>`);
  else if (pPr === "") next = `<w:pPr><w:rPr>${mark}</w:rPr></w:pPr>`;
  else next = pPr.replace(/\/>$/, `><w:rPr>${mark}</w:rPr></w:pPr>`);
  return `${open}${next}${inner}</w:p>`;
}

export function paragraphMarkAuthor(paragraphXml: string, kind: "del" | "ins"): string | undefined {
  const { pPr } = splitParagraph(paragraphXml);
  const match = new RegExp(`<w:rPr\\b[\\s\\S]*?<w:${kind}\\b([^>]*)\\/>`).exec(pPr);
  if (!match?.[1]) return undefined;
  return attrValue(match[1], "w:author");
}
