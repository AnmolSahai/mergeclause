import { XMLParser } from "fast-xml-parser";
import { assignNumbering } from "../ast/numbering.js";
import { listNumberingForParagraphs } from "../ooxml/word-numbering.js";
import {
  ClauseSchema,
  type Clause,
  type CommentModel,
  type DocumentAst,
  type PersonModel,
} from "../ast/schema.js";
import { extractCrossRefs, extractDefinitions } from "../ast/terms.js";
import { MergeclauseError } from "../errors.js";
import { DocxFile } from "../ooxml/docx-file.js";
import { estimatedPageBreaks, longestTextNode, PACKAGE_LIMITS } from "../ooxml/limits.js";
import { commentAnchorIds, extractParagraphPlainText, paragraphSlots, sliceParagraphs } from "../ooxml/paragraphs.js";
import { assertWellFormed } from "../ooxml/xml.js";

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  isArray: (tagName) => ["comment", "person", "p", "r", "t", "commentEx"].includes(tagName),
});

export interface ParsedDocx {
  ast: DocumentAst;
  file: DocxFile;
}

export async function parseDocx(path: string): Promise<ParsedDocx> {
  const file = await DocxFile.open(path);
  const ast = await parseDocxFile(file);
  return { ast, file };
}

export async function parseDocxBuffer(buf: Uint8Array): Promise<ParsedDocx> {
  const file = await DocxFile.fromBuffer(buf);
  const ast = await parseDocxFile(file);
  return { ast, file };
}

async function parseDocxFile(file: DocxFile): Promise<DocumentAst> {
  const documentXml = await file.text("word/document.xml");
  if (!documentXml) throw new MergeclauseError("docx is missing word/document.xml", 3, "invalid");
  assertDocumentBounds(documentXml);
  assertWellFormed(documentXml, "word/document.xml");
  const commentsXml = await file.text("word/comments.xml");
  const numberingXml = await file.text("word/numbering.xml");
  const peopleXml = await file.text("word/people.xml");
  if (commentsXml) assertWellFormed(commentsXml, "word/comments.xml");
  if (numberingXml) assertWellFormed(numberingXml, "word/numbering.xml");
  if (peopleXml) assertWellFormed(peopleXml, "word/people.xml");
  const slices = sliceParagraphs(documentXml);
  const slots = paragraphSlots(documentXml);
  const accepted = slices.map((slice) => extractParagraphPlainText(slice.xml).accepted);
  const numbered = assignNumbering(accepted);
  const listed = listNumberingForParagraphs(
    slices.map((slice) => slice.xml),
    numberingXml,
  );
  const seenIds = new Set<string>();
  const clauses: Clause[] = slices.map((slice, index) => {
    const extracted = extractParagraphPlainText(slice.xml);
    const numbering = numbered[index]?.numbering ?? listed[index];
    const clause: Clause = {
      id: uniqueClauseId(slice.paraId, index, seenIds),
      path: numbering?.label ?? `p${index}`,
      index,
      prefixRaw: numbered[index]?.prefixRaw ?? "",
      text: extracted.accepted,
      body: numbered[index]?.body ?? "",
      hasTrackedChanges: extracted.hasTrackedChanges,
      crossRefs: extractCrossRefs(numbered[index]?.body ?? ""),
      definitions: extractDefinitions(numbered[index]?.body ?? ""),
      source: "docx",
      rawXml: slice.xml,
    };
    if (slice.paraId) clause.paraId = slice.paraId;
    if (slots.length === slices.length) clause.slot = slots[index] ?? "body";
    if (numbering) clause.numbering = numbering;
    return ClauseSchema.parse(clause);
  });
  const comments = parseComments(commentsXml);
  const anchors = new Map<string, string>();
  for (const clause of clauses) {
    if (!clause.rawXml || !clause.paraId) continue;
    for (const id of commentAnchorIds(clause.rawXml)) anchors.set(id, clause.paraId);
  }
  for (const comment of comments) {
    const anchor = anchors.get(comment.id);
    if (anchor) comment.anchorParaId = anchor;
  }
  const people = parsePeople(peopleXml);
  return { source: "docx", clauses, comments, people };
}

function uniqueClauseId(paraId: string | undefined, index: number, seen: Set<string>): string {
  const base = paraId ?? `p${index}`;
  if (!seen.has(base)) {
    seen.add(base);
    return base;
  }
  let n = 2;
  let id = `${base}#${n}`;
  while (seen.has(id)) {
    n += 1;
    id = `${base}#${n}`;
  }
  seen.add(id);
  return id;
}

function assertDocumentBounds(xml: string): void {
  if (xml.length > PACKAGE_LIMITS.maxDocumentXmlChars) {
    throw new MergeclauseError(`word/document.xml exceeds ${PACKAGE_LIMITS.maxDocumentXmlChars} characters`, 3, "invalid");
  }
  const paragraphs = xml.match(/<w:p(?=[\s>/])/g)?.length ?? 0;
  if (paragraphs > PACKAGE_LIMITS.maxParagraphs) {
    throw new MergeclauseError(`docx has ${paragraphs} paragraphs; limit is ${PACKAGE_LIMITS.maxParagraphs}`, 3, "invalid");
  }
  const breaks = estimatedPageBreaks(xml);
  if (breaks > PACKAGE_LIMITS.maxPageBreaks) {
    throw new MergeclauseError(`docx has ${breaks} page breaks; limit is ${PACKAGE_LIMITS.maxPageBreaks}`, 3, "invalid");
  }
  const textNode = longestTextNode(xml);
  if (textNode > PACKAGE_LIMITS.maxTextNodeChars) {
    throw new MergeclauseError(`docx text run exceeds ${PACKAGE_LIMITS.maxTextNodeChars} characters`, 3, "invalid");
  }
}

function parseComments(xml: string | undefined): CommentModel[] {
  if (!xml) return [];
  const parsed = parseXmlTree(xml, "word/comments.xml");
  const root = asRecord(parsed["comments"]);
  const comments = asArray(root?.["comment"]);
  return comments.map((node) => {
    const record = asRecord(node) ?? {};
    const paragraphs = asArray(record["p"]);
    const paragraphParaIds = paragraphs
      .map((paragraph) => asRecord(paragraph)?.["@_paraId"])
      .filter((value): value is string => typeof value === "string");
    const paragraphTexts = paragraphs.map((paragraph) => collectText(paragraph));
    const paraId = paragraphParaIds[paragraphParaIds.length - 1];
    const comment: CommentModel = {
      id: String(record["@_id"] ?? ""),
      author: String(record["@_author"] ?? ""),
      text: collectText(record),
    };
    const date = record["@_date"];
    const initials = record["@_initials"];
    if (typeof date === "string") comment.date = date;
    if (typeof initials === "string") comment.initials = initials;
    if (paragraphParaIds.length > 0) comment.paragraphParaIds = paragraphParaIds;
    if (paragraphTexts.length > 0) comment.paragraphTexts = paragraphTexts;
    if (paraId) comment.paraId = paraId;
    return comment;
  });
}

function parsePeople(xml: string | undefined): PersonModel[] {
  if (!xml) return [];
  const parsed = parseXmlTree(xml, "word/people.xml");
  const root = asRecord(parsed["people"]);
  return asArray(root?.["person"]).map((node) => {
    const record = asRecord(node) ?? {};
    const presence = asRecord(record["presenceInfo"]);
    const person: PersonModel = { author: String(record["@_author"] ?? "") };
    const provider = presence?.["@_providerId"];
    const user = presence?.["@_userId"];
    if (typeof provider === "string") person.providerId = provider;
    if (typeof user === "string") person.userId = user;
    return person;
  });
}

function parseXmlTree(xml: string, label: string): Record<string, unknown> {
  try {
    return xmlParser.parse(xml) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof MergeclauseError) throw error;
    const message = error instanceof Error ? error.message : "invalid XML";
    throw new MergeclauseError(`${label} is not well-formed XML (${message})`, 3, "invalid");
  }
}

function collectText(node: unknown): string {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (!node || typeof node !== "object") return "";
  const record = node as Record<string, unknown>;
  if ("#text" in record && !("t" in record) && !("r" in record) && !("p" in record)) {
    return String(record["#text"] ?? "");
  }
  let text = "";
  if ("t" in record) text += collectText(record["t"]);
  if ("delText" in record) text += collectText(record["delText"]);
  for (const key of ["r", "p", "ins", "hyperlink", "smartTag", "sdt", "sdtContent"]) {
    if (key in record) text += collectText(record[key]);
  }
  return text;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}
