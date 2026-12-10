import {
  MergeclauseError,
  lintDocument,
  mergeDocuments,
  parseDocxBuffer,
  parsePdfBytes,
  parsePlaybook,
  semanticDiff,
  type DocumentAst,
  type LintViolation,
  type MergeResult,
  type ParsedDocx,
  type SemanticDiff,
} from "../../../packages/core/src/index.js";
import { PAID_CPU_MAX_DOCUMENT_XML_CHARS, PAID_CPU_MAX_PARAGRAPHS, assertFileCpuBudget, assertMergeCpuBudget } from "./bytes.js";

type FileKind = "docx" | "pdf" | "other";

export interface ParsedUpload {
  ast: DocumentAst;
  docx?: ParsedDocx;
}

export function fileKind(name: string): FileKind {
  const lower = name.toLowerCase();
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".pdf")) return "pdf";
  return "other";
}

export async function parseNamedBytes(name: string, bytes: Uint8Array, paidCpu = false): Promise<ParsedUpload> {
  assertFileCpuBudget(name, bytes.byteLength, paidCpu);
  // pdf.js can detach the buffer it parses. Keep the caller's bytes intact.
  const owned = new Uint8Array(bytes);
  const kind = fileKind(name);
  switch (kind) {
    case "docx": {
      const docx = await parseDocxBuffer(owned);
      if (paidCpu) assertHostedShape(name, docx.ast.clauses.length, await docx.file.text("word/document.xml"));
      return { ast: docx.ast, docx };
    }
    case "pdf": {
      const ast = await parsePdfBytes(owned);
      if (paidCpu) assertHostedShape(name, ast.clauses.length, undefined);
      return { ast };
    }
    case "other":
      throw new MergeclauseError(`unsupported file type for ${name}`, 3, "usage");
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}

function assertHostedShape(name: string, paragraphs: number, documentXml: string | undefined): void {
  if (paragraphs > PAID_CPU_MAX_PARAGRAPHS) {
    throw new MergeclauseError(
      `${name} has ${paragraphs} paragraphs; the hosted server accepts up to ${PAID_CPU_MAX_PARAGRAPHS}. Run mergeclause locally for this contract.`,
      3,
      "usage",
    );
  }
  if (documentXml && documentXml.length > PAID_CPU_MAX_DOCUMENT_XML_CHARS) {
    throw new MergeclauseError(
      `${name} is too large for the hosted server (${documentXml.length} characters of word/document.xml; limit ${PAID_CPU_MAX_DOCUMENT_XML_CHARS}). Run mergeclause locally for this contract.`,
      3,
      "usage",
    );
  }
}

export function textField(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== "string" || value.length === 0) return undefined;
  return value;
}

export async function fileField(form: FormData, name: string): Promise<File> {
  const value = form.get(name);
  if (!(value instanceof File)) throw new MergeclauseError(`expected multipart file ${name}`, 3, "usage");
  return value;
}

export async function diffUploads(left: File, right: File, semantic: boolean, paidCpu = false): Promise<SemanticDiff> {
  const [leftDoc, rightDoc] = await Promise.all([
    parseNamedBytes(left.name, new Uint8Array(await left.arrayBuffer()), paidCpu),
    parseNamedBytes(right.name, new Uint8Array(await right.arrayBuffer()), paidCpu),
  ]);
  return semanticDiff(leftDoc.ast, rightDoc.ast, {
    leftLabel: left.name,
    rightLabel: right.name,
    semantic,
  });
}

export async function mergeUploads(
  base: File,
  left: File,
  right: File,
  options: {
    leftAuthor?: string;
    rightAuthor?: string;
    date?: string;
    resolutions?: Record<string, "left" | "right" | "base">;
    paidCpu?: boolean;
  },
): Promise<MergeResult> {
  const paidCpu = options.paidCpu === true;
  assertMergeCpuBudget(paidCpu);
  const [baseDoc, leftDoc, rightDoc] = await Promise.all([
    parseNamedBytes(base.name, new Uint8Array(await base.arrayBuffer()), paidCpu),
    parseNamedBytes(left.name, new Uint8Array(await left.arrayBuffer()), paidCpu),
    parseNamedBytes(right.name, new Uint8Array(await right.arrayBuffer()), paidCpu),
  ]);
  if (!baseDoc.docx || !leftDoc.docx || !rightDoc.docx) throw new MergeclauseError("merge requires three .docx files", 3, "usage");
  return mergeDocuments({
    base: baseDoc.docx,
    left: leftDoc.docx,
    right: rightDoc.docx,
    leftAuthor: options.leftAuthor ?? "Left",
    rightAuthor: options.rightAuthor ?? "Right",
    ...(options.date ? { date: options.date } : {}),
    ...(options.resolutions ? { resolutions: options.resolutions } : {}),
  });
}

export async function lintUpload(file: File, rules: string, paidCpu = false): Promise<LintViolation[]> {
  const parsed = await parseNamedBytes(file.name, new Uint8Array(await file.arrayBuffer()), paidCpu);
  const playbook = parsePlaybook(rules);
  return lintDocument(parsed.ast, playbook);
}
