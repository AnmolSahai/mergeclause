import { diff_match_patch } from "diff-match-patch";
import { escapeAttr, escapeXml } from "../ooxml/xml.js";
import { extractParagraphPlainText, replaceParagraphBody, splitParagraph } from "../ooxml/paragraphs.js";
import { revisionRuns } from "./ooxml-writer.js";
import { diffText } from "../diff/token-diff.js";

interface RunSeg {
  kind: "run";
  xml: string;
  text: string;
  rPr: string;
  open: string;
  start: number;
  end: number;
}

interface GapSeg {
  kind: "gap";
  xml: string;
  at: number;
}

type Seg = RunSeg | GapSeg;

/**
 * Apply a text edit inside the paragraph's existing runs. Untouched runs stay
 * byte-identical, including rsid, proofErr, and bookmarks that sit between them.
 * A change that lands in the middle of a run splits that run and keeps the
 * original run's rsid on each piece. Empty runs (comment references) stay put.
 */
export function rewriteParagraphText(paragraphXml: string, newText: string, author: string, date: string): string {
  const accepted = extractParagraphPlainText(paragraphXml).accepted;
  if (accepted === newText) return paragraphXml;
  const { inner } = splitParagraph(paragraphXml);
  const segs = segmentInner(inner);
  const runs = segs.filter((seg): seg is RunSeg => seg.kind === "run");
  const base = runs.map((run) => run.text).join("");
  if (base !== accepted || runs.length === 0) {
    return replaceParagraphBody(paragraphXml, revisionRuns(diffText(accepted, newText), author, date));
  }
  return replaceParagraphBody(paragraphXml, rebuildInner(segs, base, newText, author, date));
}

function segmentInner(inner: string): Seg[] {
  const segs: Seg[] = [];
  let cursor = 0;
  let charPos = 0;
  while (cursor < inner.length) {
    const runAt = findRunOpen(inner, cursor);
    if (runAt < 0) {
      const rest = inner.slice(cursor);
      if (rest.length > 0) segs.push({ kind: "gap", xml: rest, at: charPos });
      break;
    }
    if (runAt > cursor) segs.push({ kind: "gap", xml: inner.slice(cursor, runAt), at: charPos });
    const runEnd = findRunClose(inner, runAt);
    if (runEnd < 0) {
      segs.push({ kind: "gap", xml: inner.slice(runAt), at: charPos });
      break;
    }
    const xml = inner.slice(runAt, runEnd);
    const text = extractParagraphPlainText(xml).accepted;
    if (text.length === 0) {
      segs.push({ kind: "gap", xml, at: charPos });
      cursor = runEnd;
      continue;
    }
    const open = /^<w:r\b[^>]*>/.exec(xml)?.[0] ?? "<w:r>";
    segs.push({
      kind: "run",
      xml,
      text,
      rPr: runProperties(xml),
      open,
      start: charPos,
      end: charPos + text.length,
    });
    charPos += text.length;
    cursor = runEnd;
  }
  return segs;
}

function findRunOpen(xml: string, from: number): number {
  const re = /<w:r(?=[\s>/])/g;
  re.lastIndex = from;
  const match = re.exec(xml);
  return match ? match.index : -1;
}

function findRunClose(xml: string, open: number): number {
  const start = xml.indexOf(">", open);
  if (start < 0) return -1;
  if (xml[start - 1] === "/") return start + 1;
  const re = /<w:r(?=[\s>/])|<\/w:r>/g;
  re.lastIndex = start + 1;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml))) {
    if (match[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) return match.index + match[0].length;
      continue;
    }
    const gt = xml.indexOf(">", match.index);
    if (gt > 0 && xml[gt - 1] === "/") continue;
    depth += 1;
  }
  return -1;
}

function runProperties(runXml: string): string {
  const match = /<w:rPr\b[\s\S]*?<\/w:rPr>/.exec(runXml);
  return match?.[0] ?? "";
}

function rebuildInner(segs: readonly Seg[], base: string, next: string, author: string, date: string): string {
  const engine = new diff_match_patch();
  const raw = engine.diff_main(base, next);
  engine.diff_cleanupSemantic(raw);
  const diffs = raw.filter((entry) => entry[1].length > 0);
  let out = "";
  let di = 0;
  let off = 0;
  let basePos = 0;
  let emittedRunEnd = -1;

  const emitInsertsAt = (pos: number): void => {
    while (di < diffs.length && diffs[di]?.[0] === 1 && basePos === pos) {
      out += insertedRun(diffs[di]?.[1] ?? "", rPrAt(segs, pos), author, date);
      di += 1;
      off = 0;
    }
  };

  for (const seg of segs) {
    if (seg.kind === "gap") {
      // An insertion at a run boundary belongs to the run that just ended, before the marks that follow it.
      if (emittedRunEnd === seg.at) emitInsertsAt(seg.at);
      out += seg.xml;
      continue;
    }
    if (emittedRunEnd !== seg.start) emitInsertsAt(seg.start);
    let local = 0;
    while (local < seg.text.length) {
      const current = diffs[di];
      if (!current) break;
      const op = current[0];
      const chunk = current[1];
      if (op === 1) {
        emitInsertsAt(basePos);
        continue;
      }
      const take = Math.min(chunk.length - off, seg.text.length - local);
      const text = seg.text.slice(local, local + take);
      if (op === 0 && local === 0 && take === seg.text.length) out += seg.xml;
      else if (op === 0) out += runXml(seg.open, seg.rPr, text, false);
      else {
        out += `<w:del w:id="__REV__" w:author="${escapeAttr(author)}" w:date="${escapeAttr(date)}">${runXml(seg.open, seg.rPr, text, true)}</w:del>`;
      }
      local += take;
      basePos += take;
      off += take;
      if (off === chunk.length) {
        di += 1;
        off = 0;
      }
    }
    emittedRunEnd = seg.end;
  }
  emitInsertsAt(basePos);
  return out;
}

function insertedRun(text: string, rPr: string, author: string, date: string): string {
  return `<w:ins w:id="__REV__" w:author="${escapeAttr(author)}" w:date="${escapeAttr(date)}">${runXml("<w:r>", rPr, text, false)}</w:ins>`;
}

function rPrAt(segs: readonly Seg[], index: number): string {
  let previous = "";
  for (const seg of segs) {
    if (seg.kind !== "run") continue;
    if (seg.start <= index && index <= seg.end) return seg.rPr;
    if (seg.end <= index) previous = seg.rPr;
  }
  return previous;
}

function runXml(open: string, rPr: string, text: string, deleted: boolean): string {
  if (!text) return "";
  const tag = deleted ? "w:delText" : "w:t";
  return `${open}${rPr}<${tag} xml:space="preserve">${escapeXml(text)}</${tag}></w:r>`;
}
