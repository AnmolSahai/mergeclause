import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist/legacy/build/pdf.mjs";
import { assignNumbering } from "../ast/numbering.js";
import { ClauseSchema, type Clause, type DocumentAst } from "../ast/schema.js";
import { extractCrossRefs, extractDefinitions } from "../ast/terms.js";
import { MergeclauseError } from "../errors.js";
import { PACKAGE_LIMITS } from "../ooxml/limits.js";
import { cleanExtractedText } from "../ast/text.js";

const require = createRequire(import.meta.url);
const workerPath = require.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs");
const standardFonts = join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts");
GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;

/** pdf.js appends font file names to this URL, so it has to end in a slash on every platform. */
function directoryUrl(path: string): string {
  const url = pathToFileURL(path);
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
}

interface PdfTextItem {
  str: string;
  transform: number[];
  width?: number;
  height?: number;
}

interface PdfPageProxy {
  getViewport(params: { scale: number }): { width: number; height: number };
  getTextContent(): Promise<{ items: unknown[] }>;
}

interface PdfDocumentProxy {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageProxy>;
  destroy(): Promise<void>;
}

export interface PdfLine {
  page: number;
  y: number;
  x: number;
  text: string;
  pageHeight: number;
}

const PAGE_NUMBER = /^(?:page\s+)?\d+(?:\s*(?:of|\/)\s*\d+)?$/i;
const DASHED_PAGE = /^[-–—]?\s*\d+\s*[-–—]?$/;

export async function parsePdf(path: string): Promise<DocumentAst> {
  const data = new Uint8Array(await readFile(path));
  return parsePdfBytes(data);
}

export async function parsePdfBytes(data: Uint8Array): Promise<DocumentAst> {
  const task = getDocument({
    data,
    isEvalSupported: false,
    useSystemFonts: false,
    standardFontDataUrl: directoryUrl(standardFonts),
    verbosity: 0,
  });
  const doc = (await task.promise) as PdfDocumentProxy;
  try {
    if (doc.numPages > PACKAGE_LIMITS.maxPdfPages) {
      throw new MergeclauseError(`pdf has ${doc.numPages} pages; limit is ${PACKAGE_LIMITS.maxPdfPages}`, 3, "invalid");
    }
    const lines: PdfLine[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      lines.push(...linesFromItems(content.items, pageNumber, viewport.height));
    }
    const kept = stripRunningMatter(lines);
    const paragraphs = paragraphsFromLines(kept).map((text) => cleanExtractedText(text)).filter((text) => text.length > 0);
    const numbered = assignNumbering(paragraphs);
    const clauses: Clause[] = paragraphs.map((text, index) => {
      const info = numbered[index];
      const numbering = info?.numbering;
      const clause: Clause = {
        id: `pdf-p${index}`,
        path: numbering?.label ?? `p${index}`,
        index,
        prefixRaw: info?.prefixRaw ?? "",
        text,
        body: info?.body ?? "",
        hasTrackedChanges: false,
        crossRefs: extractCrossRefs(info?.body ?? ""),
        definitions: extractDefinitions(info?.body ?? ""),
        source: "pdf",
      };
      if (numbering) clause.numbering = numbering;
      return ClauseSchema.parse(clause);
    });
    return { source: "pdf", clauses, comments: [], people: [] };
  } finally {
    await doc.destroy();
  }
}

function linesFromItems(items: unknown[], page: number, pageHeight: number): PdfLine[] {
  const textItems = items.filter((item): item is PdfTextItem => {
    if (!item || typeof item !== "object") return false;
    return "str" in item && typeof (item as PdfTextItem).str === "string" && "transform" in item;
  });
  const sorted = [...textItems].sort((a, b) => b.transform[5]! - a.transform[5]! || a.transform[4]! - b.transform[4]!);
  const groups: PdfTextItem[][] = [];
  for (const item of sorted) {
    const y = item.transform[5] ?? 0;
    const current = groups[groups.length - 1];
    const currentY = current?.[0]?.transform[5] ?? y;
    if (!current || Math.abs(currentY - y) > 3) groups.push([item]);
    else current.push(item);
  }
  return groups.flatMap((group) => {
    const ordered = [...group].sort((a, b) => (a.transform[4] ?? 0) - (b.transform[4] ?? 0));
    const segments: PdfLine[] = [];
    let text = "";
    let lastEnd = 0;
    let startX = ordered[0]?.transform[4] ?? 0;
    const y = ordered[0]?.transform[5] ?? 0;
    const flush = (): void => {
      const trimmed = text.replace(/\s+/g, " ").trim();
      if (trimmed) segments.push({ page, y, x: startX, text: trimmed, pageHeight });
      text = "";
    };
    for (const item of ordered) {
      const x = item.transform[4] ?? 0;
      const gap = x - lastEnd;
      // A gap this wide is another column, not a justified word space.
      if (text && gap > 72) {
        flush();
        startX = x;
      } else if (text && !text.endsWith(" ") && !item.str.startsWith(" ") && gap > 1.5) {
        text += " ";
      }
      if (!text) startX = x;
      text += item.str;
      lastEnd = x + (item.width ?? item.str.length * 6);
    }
    flush();
    return segments;
  });
}

export function stripRunningMatter(lines: readonly PdfLine[]): PdfLine[] {
  const headerTexts = new Map<string, number>();
  const footerTexts = new Map<string, number>();
  for (const line of lines) {
    const key = line.text.toLowerCase();
    if (!key) continue;
    if (isHeader(line)) headerTexts.set(key, (headerTexts.get(key) ?? 0) + 1);
    if (isFooter(line)) footerTexts.set(key, (footerTexts.get(key) ?? 0) + 1);
  }
  const repeatedHeader = new Set([...headerTexts].filter(([, count]) => count >= 2).map(([text]) => text));
  const repeatedFooter = new Set([...footerTexts].filter(([, count]) => count >= 2).map(([text]) => text));
  return lines.filter((line) => {
    const key = line.text.toLowerCase();
    if (!key) return false;
    if (isHeader(line) && (repeatedHeader.has(key) || isPageNumber(line.text))) return false;
    if (isFooter(line) && (repeatedFooter.has(key) || isPageNumber(line.text))) return false;
    return true;
  });
}

function isHeader(line: PdfLine): boolean {
  return line.y >= line.pageHeight - 72;
}

function isFooter(line: PdfLine): boolean {
  return line.y <= 72;
}

function isPageNumber(text: string): boolean {
  const trimmed = text.trim();
  return PAGE_NUMBER.test(trimmed) || DASHED_PAGE.test(trimmed);
}

function paragraphsFromLines(lines: readonly PdfLine[]): string[] {
  const byPage = new Map<number, PdfLine[]>();
  for (const line of lines) {
    const page = byPage.get(line.page) ?? [];
    page.push(line);
    byPage.set(line.page, page);
  }
  const paragraphs: string[] = [];
  for (const page of [...byPage.keys()].sort((a, b) => a - b)) {
    const columns = clusterColumns(byPage.get(page) ?? []);
    for (const column of columns) paragraphs.push(...joinColumn(column));
  }
  return paragraphs;
}

function clusterColumns(lines: readonly PdfLine[]): PdfLine[][] {
  const columns: PdfLine[][] = [];
  for (const line of [...lines].sort((a, b) => a.x - b.x)) {
    const column = columns.find((candidate) => Math.abs(columnX(candidate) - line.x) < 72);
    if (column) column.push(line);
    else columns.push([line]);
  }
  return columns.sort((a, b) => columnX(a) - columnX(b));
}

function columnX(lines: readonly PdfLine[]): number {
  const values = lines.map((line) => line.x).sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] ?? 0;
}

function joinColumn(lines: readonly PdfLine[]): string[] {
  const sorted = [...lines].sort((a, b) => b.y - a.y);
  const paragraphs: string[][] = [];
  let current: PdfLine[] = [];
  for (const line of sorted) {
    const prev = current[current.length - 1];
    const gap = prev ? prev.y - line.y : 0;
    if (!prev || gap > 18) {
      if (current.length > 0) paragraphs.push(current.map((item) => item.text));
      current = [line];
    } else current.push(line);
  }
  if (current.length > 0) paragraphs.push(current.map((item) => item.text));
  return paragraphs.map((parts) => parts.join(" "));
}
