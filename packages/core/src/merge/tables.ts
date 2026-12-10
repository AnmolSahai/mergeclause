import { extractParagraphPlainText } from "../ooxml/paragraphs.js";
import { escapeAttr } from "../ooxml/xml.js";

export interface RowInsert {
  tableIndex: number;
  afterParaId: string | null;
  xml: string;
  paraIds: string[];
  author: "left" | "right";
}

export interface RowDelete {
  tableIndex: number;
  rowIndex: number;
  author: "left" | "right" | "both";
}

export interface TablePlan {
  skipParaIds: Set<string>;
  insertions: RowInsert[];
  deletions: RowDelete[];
  warnings: string[];
}

interface RowInfo {
  xml: string;
  paraIds: string[];
  text: string;
}

interface TableInfo {
  rows: RowInfo[];
}

interface RowMatch {
  sideIndex: number;
  row: RowInfo;
}

export function planTableRows(baseXml: string, leftXml: string, rightXml: string): TablePlan {
  const base = tablesOf(baseXml);
  const left = tablesOf(leftXml);
  const right = tablesOf(rightXml);
  const warnings: string[] = [];
  const skipParaIds = new Set<string>();
  const insertions: RowInsert[] = [];
  const deletions: RowDelete[] = [];
  if (left.length !== base.length || right.length !== base.length) {
    warnings.push("table count differs between versions; shared tables were merged and extra tables were left out");
  }
  const count = Math.min(base.length, left.length, right.length);
  for (let tableIndex = 0; tableIndex < count; tableIndex += 1) {
    const baseTable = base[tableIndex];
    const leftTable = left[tableIndex];
    const rightTable = right[tableIndex];
    if (!baseTable || !leftTable || !rightTable) continue;
    const leftMatch = matchRows(baseTable.rows, leftTable.rows);
    const rightMatch = matchRows(baseTable.rows, rightTable.rows);
    baseTable.rows.forEach((row, rowIndex) => {
      const leftRow = leftMatch.get(rowIndex);
      const rightRow = rightMatch.get(rowIndex);
      if (leftRow && rightRow) return;
      if (!leftRow && !rightRow) {
        deletions.push({ tableIndex, rowIndex, author: "both" });
        return;
      }
      if (!leftRow && rightRow && row.text === rightRow.row.text) {
        deletions.push({ tableIndex, rowIndex, author: "left" });
        return;
      }
      if (!rightRow && leftRow && row.text === leftRow.row.text) {
        deletions.push({ tableIndex, rowIndex, author: "right" });
        return;
      }
      warnings.push(
        `table ${tableIndex + 1} row ${rowIndex + 1}: one side deleted the row and the other edited it; the row was kept`,
      );
    });
    collectInserts(leftTable, leftMatch, baseTable, tableIndex, "left", insertions, skipParaIds);
    collectInserts(rightTable, rightMatch, baseTable, tableIndex, "right", insertions, skipParaIds);
  }
  return { skipParaIds, insertions: dedupeInserts(insertions), deletions, warnings };
}

export function applyTablePlan(
  xml: string,
  plan: TablePlan,
  leftAuthor: string,
  rightAuthor: string,
  date: string,
): string {
  let out = xml;
  const authorOf = (side: RowDelete["author"] | RowInsert["author"]): string => (side === "right" ? rightAuthor : leftAuthor);
  for (const deletion of plan.deletions) {
    out = markTableRow(out, deletion.tableIndex, deletion.rowIndex, "del", authorOf(deletion.author), date);
  }
  for (const insertion of plan.insertions) {
    const marked = markRowXml(insertion.xml, "ins", authorOf(insertion.author), date);
    out = insertRow(out, insertion.tableIndex, insertion.afterParaId, marked);
  }
  return out;
}

function dedupeInserts(insertions: readonly RowInsert[]): RowInsert[] {
  const seen = new Set<string>();
  const unique: RowInsert[] = [];
  for (const insertion of insertions) {
    const key = `${insertion.tableIndex}\n${insertion.afterParaId ?? ""}\n${extractParagraphPlainText(insertion.xml).accepted}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(insertion);
  }
  return unique;
}

function collectInserts(
  side: TableInfo,
  match: Map<number, RowMatch>,
  base: TableInfo,
  tableIndex: number,
  author: "left" | "right",
  insertions: RowInsert[],
  skipParaIds: Set<string>,
): void {
  const baseOfSide = new Map<number, number>();
  for (const [baseIndex, rowMatch] of match) baseOfSide.set(rowMatch.sideIndex, baseIndex);
  let anchor: string | null = null;
  side.rows.forEach((row, sideIndex) => {
    const baseIndex = baseOfSide.get(sideIndex);
    if (baseIndex !== undefined) {
      const baseRow = base.rows[baseIndex];
      const last = baseRow?.paraIds[baseRow.paraIds.length - 1];
      if (last) anchor = last;
      return;
    }
    insertions.push({ tableIndex, afterParaId: anchor, xml: row.xml, paraIds: row.paraIds, author });
    for (const paraId of row.paraIds) skipParaIds.add(paraId);
  });
}

function matchRows(base: readonly RowInfo[], side: readonly RowInfo[]): Map<number, RowMatch> {
  const used = new Set<number>();
  const matched = new Map<number, RowMatch>();
  const claim = (baseIndex: number, sideIndex: number): void => {
    const row = side[sideIndex];
    if (!row) return;
    used.add(sideIndex);
    matched.set(baseIndex, { sideIndex, row });
  };
  const sideByPara = new Map<string, number[]>();
  side.forEach((row, index) => {
    for (const paraId of row.paraIds) {
      const bucket = sideByPara.get(paraId);
      if (bucket) bucket.push(index);
      else sideByPara.set(paraId, [index]);
    }
  });
  base.forEach((row, index) => {
    let found = -1;
    for (const paraId of row.paraIds) {
      const bucket = sideByPara.get(paraId);
      const match = bucket?.find((candidate) => !used.has(candidate));
      if (match !== undefined) {
        found = match;
        break;
      }
    }
    if (found >= 0) claim(index, found);
  });
  base.forEach((row, index) => {
    if (matched.has(index) || row.text.length === 0) return;
    let best = -1;
    let bestScore = 0;
    side.forEach((candidate, candidateIndex) => {
      if (used.has(candidateIndex)) return;
      const score = row.text === candidate.text ? 1 : prefixScore(row.text, candidate.text);
      if (score > bestScore) {
        best = candidateIndex;
        bestScore = score;
      }
    });
    if (best >= 0 && bestScore >= 0.45) claim(index, best);
  });
  return matched;
}

function prefixScore(left: string, right: string): number {
  if (left.length < 8 || right.length < 8) return 0;
  const shorter = left.length < right.length ? left : right;
  const longer = shorter === left ? right : left;
  if (!longer.startsWith(shorter)) return 0;
  return shorter.length / longer.length;
}

function tablesOf(xml: string): TableInfo[] {
  return sliceElements(xml, "w:tbl").map((table) => ({
    rows: sliceElements(table.xml, "w:tr").map((row) => ({
      xml: row.xml,
      paraIds: [...row.xml.matchAll(/\bw14:paraId="([^"]+)"/g)].map((match) => match[1] ?? ""),
      text: extractParagraphPlainText(row.xml).accepted,
    })),
  }));
}

function markTableRow(xml: string, tableIndex: number, rowIndex: number, kind: "ins" | "del", author: string, date: string): string {
  const tables = sliceElements(xml, "w:tbl");
  const table = tables[tableIndex];
  if (!table) return xml;
  const rows = sliceElements(table.xml, "w:tr");
  const row = rows[rowIndex];
  if (!row) return xml;
  const marked = markRowXml(row.xml, kind, author, date);
  const nextTable = table.xml.slice(0, row.start) + marked + table.xml.slice(row.end);
  return xml.slice(0, table.start) + nextTable + xml.slice(table.end);
}

function insertRow(xml: string, tableIndex: number, afterParaId: string | null, rowXml: string): string {
  const tables = sliceElements(xml, "w:tbl");
  const table = tables[tableIndex];
  if (!table) return xml;
  let at = -1;
  if (!afterParaId) {
    const grid = table.xml.indexOf("</w:tblGrid>");
    at = grid >= 0 ? grid + "</w:tblGrid>".length : table.xml.indexOf(">") + 1;
  } else {
    const paraAt = table.xml.indexOf(`w14:paraId="${afterParaId}"`);
    if (paraAt >= 0) {
      const rowEnd = table.xml.indexOf("</w:tr>", paraAt);
      if (rowEnd >= 0) at = rowEnd + "</w:tr>".length;
    }
  }
  if (at < 0) return xml;
  const nextTable = table.xml.slice(0, at) + rowXml + table.xml.slice(at);
  return xml.slice(0, table.start) + nextTable + xml.slice(table.end);
}

function markRowXml(rowXml: string, kind: "ins" | "del", author: string, date: string): string {
  const mark = `<w:${kind} w:id="__REV__" w:author="${escapeAttr(author)}" w:date="${escapeAttr(date)}"/>`;
  const cellAt = rowXml.indexOf("<w:tc");
  const limit = cellAt < 0 ? rowXml.length : cellAt;
  const paired = /<w:trPr\b[\s\S]*?<\/w:trPr>/.exec(rowXml);
  if (paired && paired.index < limit) {
    if (new RegExp(`<w:${kind}\\b`).test(paired[0])) return rowXml;
    const replaced = paired[0].replace("</w:trPr>", `${mark}</w:trPr>`);
    return rowXml.slice(0, paired.index) + replaced + rowXml.slice(paired.index + paired[0].length);
  }
  const empty = /<w:trPr\b[^>]*\/>/.exec(rowXml);
  if (empty && empty.index < limit) {
    const replaced = empty[0].replace(/\/>$/, `>${mark}</w:trPr>`);
    return rowXml.slice(0, empty.index) + replaced + rowXml.slice(empty.index + empty[0].length);
  }
  return rowXml.replace(/<w:tr\b([^>]*)>/, `<w:tr$1><w:trPr>${mark}</w:trPr>`);
}

interface Slice {
  start: number;
  end: number;
  xml: string;
}

function sliceElements(xml: string, name: string): Slice[] {
  const slices: Slice[] = [];
  const pattern = new RegExp(`<${name}(?=[\\s>/])`, "g");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(xml))) {
    const start = match.index;
    const end = elementEnd(xml, start, name);
    if (end < 0) break;
    slices.push({ start, end, xml: xml.slice(start, end) });
    pattern.lastIndex = end;
  }
  return slices;
}

function elementEnd(xml: string, start: number, name: string): number {
  const openEnd = xml.indexOf(">", start);
  if (openEnd < 0) return -1;
  if (xml[openEnd - 1] === "/") return openEnd + 1;
  const pattern = new RegExp(`<${name}(?=[\\s>/])|</${name}>`, "g");
  pattern.lastIndex = openEnd + 1;
  let depth = 1;
  let nested: RegExpExecArray | null;
  while ((nested = pattern.exec(xml))) {
    if (nested[0].startsWith("</")) {
      depth -= 1;
      if (depth === 0) return nested.index + nested[0].length;
      continue;
    }
    const close = xml.indexOf(">", nested.index);
    if (close > 0 && xml[close - 1] === "/") continue;
    depth += 1;
  }
  return -1;
}
