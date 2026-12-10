import type { DocxFile } from "./docx-file.js";
import { sliceParagraphs } from "./paragraphs.js";

const HEADER_PART = /^word\/header\d+\.xml$/;
const FOOTER_PART = /^word\/footer\d+\.xml$/;

interface StoryRefs {
  headers: Set<string>;
  footers: Set<string>;
  footnotes: Set<string>;
  endnotes: Set<string>;
  footnoteHosts: Map<string, Set<string>>;
  endnoteHosts: Map<string, Set<string>>;
}

/**
 * Header, footer, note, comment, and bookmark references Word actually follows.
 * A part that is only listed in the relationships file is still unreferenced.
 */
export async function auditPackageReferences(output: DocxFile, inputs: readonly DocxFile[] = []): Promise<string[]> {
  const issues: string[] = [];
  const outputRefs = await storyRefs(output);
  const rels = await relMap(output);
  await auditParts(output, outputRefs, rels, issues);
  await auditBookmarks(output, inputs, issues);
  if (inputs.length === 0) return issues;
  const expected = await expectedRefs(inputs, output);
  for (const target of expected.headers) {
    if (!outputRefs.headers.has(target)) issues.push(`header reference to ${target} was dropped`);
  }
  for (const target of expected.footers) {
    if (!outputRefs.footers.has(target)) issues.push(`footer reference to ${target} was dropped`);
  }
  for (const id of expected.footnotes) {
    if (!outputRefs.footnotes.has(id)) issues.push(`footnote reference ${id} was dropped`);
  }
  for (const id of expected.endnotes) {
    if (!outputRefs.endnotes.has(id)) issues.push(`endnote reference ${id} was dropped`);
  }
  return issues;
}

async function auditParts(
  file: DocxFile,
  refs: StoryRefs,
  rels: Map<string, { type: string; target: string }>,
  issues: string[],
): Promise<void> {
  const names = new Set((await file.xmlParts()).map((part) => part.path));
  for (const path of names) {
    if (HEADER_PART.test(path) && !refs.headers.has(partTarget(path))) issues.push(`header part ${path} is not referenced`);
    if (FOOTER_PART.test(path) && !refs.footers.has(partTarget(path))) issues.push(`footer part ${path} is not referenced`);
  }
  if (names.has("word/footnotes.xml")) {
    const real = await noteIds(file, "word/footnotes.xml");
    if (real.size > 0 && refs.footnotes.size === 0) issues.push("footnotes part is not referenced");
    for (const id of refs.footnotes) {
      if (!real.has(id) && !(await separatorIds(file, "word/footnotes.xml")).has(id)) {
        issues.push(`footnote reference ${id} does not resolve`);
      }
    }
  } else if (refs.footnotes.size > 0) {
    issues.push("footnote reference has no footnotes part");
  }
  if (names.has("word/endnotes.xml")) {
    const real = await noteIds(file, "word/endnotes.xml");
    if (real.size > 0 && refs.endnotes.size === 0) issues.push("endnotes part is not referenced");
    for (const id of refs.endnotes) {
      if (!real.has(id) && !(await separatorIds(file, "word/endnotes.xml")).has(id)) {
        issues.push(`endnote reference ${id} does not resolve`);
      }
    }
  } else if (refs.endnotes.size > 0) {
    issues.push("endnote reference has no endnotes part");
  }
  for (const target of refs.headers) {
    if (!names.has(`word/${target}`)) issues.push(`header reference to ${target} does not resolve`);
    if (![...rels.values()].some((rel) => rel.type.endsWith("/header") && rel.target === target)) {
      issues.push(`header reference to ${target} has no relationship`);
    }
  }
  for (const target of refs.footers) {
    if (!names.has(`word/${target}`)) issues.push(`footer reference to ${target} does not resolve`);
    if (![...rels.values()].some((rel) => rel.type.endsWith("/footer") && rel.target === target)) {
      issues.push(`footer reference to ${target} has no relationship`);
    }
  }
  const comments = (await file.text("word/comments.xml")) ?? "";
  const commentIds = [...comments.matchAll(/<w:comment\b[^>]*\bw:id="([^"]+)"/g)].map((match) => match[1] ?? "");
  if (comments) {
    if (![...rels.values()].some((rel) => rel.type.endsWith("/comments"))) issues.push("comments part is not referenced");
    const document = await packageXml(file);
    for (const id of commentIds) {
      if (!new RegExp(`<w:commentReference\\b[^>]*\\bw:id="${id}"`).test(document)) {
        issues.push(`comment ${id} is not referenced`);
      }
    }
  }
  const referencedCommentIds = [...(await packageXml(file)).matchAll(/<w:commentReference\b[^>]*\bw:id="([^"]+)"/g)].map(
    (match) => match[1] ?? "",
  );
  for (const id of referencedCommentIds) {
    if (!commentIds.includes(id)) issues.push(`comment reference ${id} does not resolve`);
  }
}

async function auditBookmarks(output: DocxFile, inputs: readonly DocxFile[], issues: string[]): Promise<void> {
  for (const part of await output.xmlParts()) {
    const starts = [...part.xml.matchAll(/<w:bookmarkStart\b[^>]*>/g)].map((match) => match[0]);
    const seen = new Set<string>();
    for (const start of starts) {
      const id = /w:id="([^"]+)"/.exec(start)?.[1] ?? "";
      if (seen.has(id)) issues.push(`${part.path} duplicate bookmark id ${id}`);
      seen.add(id);
      if (!new RegExp(`<w:bookmarkEnd\\b[^>]*\\bw:id="${id}"`).test(part.xml)) {
        issues.push(`${part.path} bookmark ${id} has no bookmarkEnd`);
      }
    }
    for (const end of part.xml.matchAll(/<w:bookmarkEnd\b[^>]*\bw:id="([^"]+)"/g)) {
      const id = end[1] ?? "";
      if (!seen.has(id)) issues.push(`${part.path} bookmarkEnd ${id} has no bookmarkStart`);
    }
  }
  const names = await bookmarkNames(output);
  const targets = await fieldTargets(output);
  for (const target of targets) {
    if (names.has(target)) continue;
    if (await inheritedDangling(target, inputs)) continue;
    issues.push(`field target ${target} does not resolve to a bookmark`);
  }
}

async function expectedRefs(inputs: readonly DocxFile[], output: DocxFile): Promise<StoryRefs> {
  const outputParas = new Set(sliceParagraphs((await output.text("word/document.xml")) ?? "").map((slice) => slice.paraId ?? ""));
  const headers = new Set<string>();
  const footers = new Set<string>();
  const footnotes = new Set<string>();
  const endnotes = new Set<string>();
  for (const input of inputs) {
    const refs = await storyRefs(input);
    for (const target of refs.headers) {
      if ((await output.text(`word/${target}`)) !== undefined) headers.add(target);
    }
    for (const target of refs.footers) {
      if ((await output.text(`word/${target}`)) !== undefined) footers.add(target);
    }
    for (const id of refs.footnotes) {
      const hosts = refs.footnoteHosts.get(id);
      if (!hosts || [...hosts].some((paraId) => paraId.length === 0 || outputParas.has(paraId))) footnotes.add(id);
    }
    for (const id of refs.endnotes) {
      const hosts = refs.endnoteHosts.get(id);
      if (!hosts || [...hosts].some((paraId) => paraId.length === 0 || outputParas.has(paraId))) endnotes.add(id);
    }
  }
  return { headers, footers, footnotes, endnotes, footnoteHosts: new Map(), endnoteHosts: new Map() };
}

async function inheritedDangling(target: string, inputs: readonly DocxFile[]): Promise<boolean> {
  const holders: DocxFile[] = [];
  for (const input of inputs) {
    if ((await fieldTargets(input)).has(target)) holders.push(input);
  }
  if (holders.length === 0) return false;
  for (const holder of holders) {
    if ((await bookmarkNames(holder)).has(target)) return false;
  }
  return true;
}

async function storyRefs(file: DocxFile): Promise<StoryRefs> {
  const document = (await file.text("word/document.xml")) ?? "";
  const rels = await relMap(file);
  const headers = new Set<string>();
  const footers = new Set<string>();
  for (const match of document.matchAll(/<w:headerReference\b[^>]*>/g)) {
    const id = /r:id="([^"]+)"/.exec(match[0])?.[1];
    const target = id ? rels.get(id)?.target : undefined;
    if (target) headers.add(target);
  }
  for (const match of document.matchAll(/<w:footerReference\b[^>]*>/g)) {
    const id = /r:id="([^"]+)"/.exec(match[0])?.[1];
    const target = id ? rels.get(id)?.target : undefined;
    if (target) footers.add(target);
  }
  const footnotes = new Set<string>();
  const endnotes = new Set<string>();
  const footnoteHosts = new Map<string, Set<string>>();
  const endnoteHosts = new Map<string, Set<string>>();
  const stories = [document, ...(await storyXml(file))];
  for (const xml of stories) {
    collectNotes(xml, "w:footnoteReference", footnotes, footnoteHosts);
    collectNotes(xml, "w:endnoteReference", endnotes, endnoteHosts);
  }
  return { headers, footers, footnotes, endnotes, footnoteHosts, endnoteHosts };
}

function collectNotes(xml: string, tag: string, ids: Set<string>, hosts: Map<string, Set<string>>): void {
  for (const slice of sliceParagraphs(xml)) {
    for (const match of slice.xml.matchAll(new RegExp(`<${tag}\\b[^>]*\\bw:id="([^"]+)"`, "g"))) {
      const id = match[1] ?? "";
      ids.add(id);
      const list = hosts.get(id) ?? new Set<string>();
      if (slice.paraId) list.add(slice.paraId);
      hosts.set(id, list);
    }
  }
}

async function storyXml(file: DocxFile): Promise<string[]> {
  const xml: string[] = [];
  for (const part of await file.xmlParts()) {
    if (HEADER_PART.test(part.path) || FOOTER_PART.test(part.path)) xml.push(part.xml);
  }
  return xml;
}

async function packageXml(file: DocxFile): Promise<string> {
  const parts = [((await file.text("word/document.xml")) ?? ""), ...(await storyXml(file))];
  return parts.join("\n");
}

async function relMap(file: DocxFile): Promise<Map<string, { type: string; target: string }>> {
  const xml = (await file.text("word/_rels/document.xml.rels")) ?? "";
  const map = new Map<string, { type: string; target: string }>();
  for (const match of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(match[0])?.[1];
    const type = /Type="([^"]+)"/.exec(match[0])?.[1];
    const target = /Target="([^"]+)"/.exec(match[0])?.[1];
    if (id && type && target) map.set(id, { type, target });
  }
  return map;
}

async function noteIds(file: DocxFile, path: string): Promise<Set<string>> {
  const xml = (await file.text(path)) ?? "";
  const ids = new Set<string>();
  for (const match of xml.matchAll(/<w:(?:footnote|endnote)\b[^>]*>/g)) {
    const id = /w:id="([^"]+)"/.exec(match[0])?.[1];
    const type = /w:type="([^"]+)"/.exec(match[0])?.[1];
    if (!id || type) continue;
    ids.add(id);
  }
  return ids;
}

async function separatorIds(file: DocxFile, path: string): Promise<Set<string>> {
  const xml = (await file.text(path)) ?? "";
  const ids = new Set<string>();
  for (const match of xml.matchAll(/<w:(?:footnote|endnote)\b[^>]*>/g)) {
    const id = /w:id="([^"]+)"/.exec(match[0])?.[1];
    if (id && /w:type=/.test(match[0])) ids.add(id);
  }
  return ids;
}

async function bookmarkNames(file: DocxFile): Promise<Set<string>> {
  const names = new Set<string>();
  for (const part of await file.xmlParts()) {
    for (const match of part.xml.matchAll(/<w:bookmarkStart\b[^>]*\bw:name="([^"]+)"/g)) {
      const name = match[1] ?? "";
      if (name) names.add(name);
    }
  }
  return names;
}

async function fieldTargets(file: DocxFile): Promise<Set<string>> {
  const targets = new Set<string>();
  for (const part of await file.xmlParts()) {
    for (const match of part.xml.matchAll(/<w:instrText\b[^>]*>([^<]*)<\/w:instrText>/g)) {
      const instr = decode(match[1] ?? "");
      const ref = /\b(?:REF|PAGEREF)\s+([^\s\\]+)/i.exec(instr);
      if (ref?.[1]) targets.add(ref[1]);
      const link = /\bHYPERLINK\b[^<]*?\\l\s+(?:"([^"]+)"|([^\s\\]+))/i.exec(instr);
      const name = link?.[1] ?? link?.[2];
      if (name) targets.add(name);
    }
  }
  return targets;
}

function decode(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function partTarget(path: string): string {
  return path.replace(/^word\//, "");
}
