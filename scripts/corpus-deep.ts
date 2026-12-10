import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { semanticDiff } from "../packages/core/src/diff/semantic.ts";
import { MergeclauseError } from "../packages/core/src/errors.ts";
import { mergeDocuments } from "../packages/core/src/merge/three-way.ts";
import { listRevisionReport, plainDocumentText, traceClauses, writeRevisedCopy } from "../packages/core/src/merge/revisions.ts";
import { rewriteParagraphText } from "../packages/core/src/merge/run-edit.ts";
import { DocxFile } from "../packages/core/src/ooxml/docx-file.ts";
import { auditPackageReferences } from "../packages/core/src/ooxml/package-refs.ts";
import { sliceParagraphs, spliceParagraphs } from "../packages/core/src/ooxml/paragraphs.ts";
import { parseDocxBuffer, type ParsedDocx } from "../packages/core/src/parsers/docx-parser.ts";

const DATE = "2026-06-01T00:00:00Z";
const CACHE = join(process.cwd(), "corpus-cache");
const OUT = join(process.cwd(), "stress-out/corpus");

interface Source {
  id: string;
  license: string;
  files?: string[];
  localFiles?: string[];
}

interface SourceReport {
  id: string;
  files: number;
  skipped: number;
  inputInvalid: number;
  crash: number;
  invalidOutput: number;
  wrong: number;
  ok: number;
  notes: string[];
  referenceHits: string[];
}

async function main(): Promise<void> {
  await mkdir(CACHE, { recursive: true });
  await mkdir(OUT, { recursive: true });
  const dotnet = process.env.DOTNET_ROOT ? join(process.env.DOTNET_ROOT, "dotnet") : "dotnet";
  execFileSync(dotnet, ["build", join(process.cwd(), "tools/ooxml-validate"), "-c", "Release", "--nologo", "-v", "q"], { stdio: "ignore" });
  const manifest = JSON.parse(await readFile(join(process.cwd(), "corpus/manifest.json"), "utf8")) as { sources: Source[] };
  const reports: SourceReport[] = [];
  for (const source of manifest.sources) {
    const report: SourceReport = {
      id: source.id,
      files: 0,
      skipped: 0,
      inputInvalid: 0,
      crash: 0,
      invalidOutput: 0,
      wrong: 0,
      ok: 0,
      notes: [],
      referenceHits: [],
    };
    const paths: string[] = [];
    for (const url of source.files ?? []) {
      const name = `${source.id}-${paths.length}.docx`;
      const dest = join(CACHE, name);
      try {
        const response = await fetch(url);
        if (!response.ok) {
          report.skipped += 1;
          report.notes.push(`${response.status} ${url}`);
          continue;
        }
        await writeFile(dest, new Uint8Array(await response.arrayBuffer()));
        paths.push(dest);
      } catch (error) {
        report.skipped += 1;
        report.notes.push(`${error instanceof Error ? error.message : String(error)} ${url}`);
      }
    }
    for (const local of source.localFiles ?? []) paths.push(join(process.cwd(), local));
    report.files = paths.length;
    for (const path of paths) {
      try {
        const baseBytes = new Uint8Array(await readFile(path));
        const base = await parseDocxBuffer(baseBytes);
        const outcome = await exercise(base, path, report.referenceHits);
        if (outcome === "ok") report.ok += 1;
        else if (outcome === "wrong") report.wrong += 1;
        else if (outcome === "invalid") report.invalidOutput += 1;
      } catch (error) {
        if (error instanceof MergeclauseError) {
          report.inputInvalid += 1;
          report.notes.push(`${path.slice(path.lastIndexOf("/") + 1)}: ${error.message}`);
        } else {
          report.crash += 1;
          report.notes.push(`${path.slice(path.lastIndexOf("/") + 1)}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    reports.push(report);
    console.log(JSON.stringify(report));
  }
  await writeFile(join(OUT, "report.json"), `${JSON.stringify({ reports }, null, 2)}\n`);
}

async function exercise(base: ParsedDocx, path: string, referenceHits: string[]): Promise<"ok" | "wrong" | "invalid"> {
  const document = (await base.file.text("word/document.xml")) ?? "";
  const slices = sliceParagraphs(document);
  const body = slices
    .map((slice, index) => ({ index, text: base.ast.clauses[index]?.text ?? "", xml: slice.xml }))
    .filter((paragraph) => paragraph.text.trim().length > 12);
  if (body.length === 0) return "ok";
  const target = body[0]!;
  const wordChanged = target.text.replace(/\b(\p{L}{4,})\b/u, (word) => `${word}x`);
  const inserted = `${target.xml.replace(/w14:paraId="[^"]+"/, 'w14:paraId="ABCDEF01"').replace(/w14:textId="[^"]+"/, 'w14:textId="ABCDEF01"')}`;
  const wordXml = replaceParagraph(document, target.index, rewriteParagraphText(target.xml, wordChanged, "Corpus", DATE));
  const insertXml = replaceParagraph(document, target.index, `${target.xml}${inserted}`);
  const deleteIndex = body.length > 1 ? body[1]!.index : target.index;
  const deleteXml = replaceParagraph(document, deleteIndex, "");
  const table = base.ast.clauses.find((clause) => clause.slot === "table" && clause.text.trim().length > 4);
  const list = base.ast.clauses.find((clause) => clause.numbering && clause.text.trim().length > 4);
  const left = await withDocument(base, wordXml);
  const rightParts = [insertXml];
  if (table?.rawXml && table.text) {
    const tableIndex = slices.findIndex((slice) => slice.xml === table.rawXml);
    if (tableIndex >= 0) rightParts.push(replaceParagraph(document, tableIndex, rewriteParagraphText(table.rawXml, `${table.text} cell`, "Corpus", DATE)));
  }
  if (list?.rawXml && list.text) {
    const listIndex = slices.findIndex((slice) => slice.xml === list.rawXml);
    if (listIndex >= 0) rightParts.push(replaceParagraph(document, listIndex, rewriteParagraphText(list.rawXml, `${list.text} item`, "Corpus", DATE)));
  }
  rightParts.push(deleteXml);
  const right = await withDocument(base, rightParts[0] ?? document);
  const swapped = reorder(document);
  const reordered = swapped ? await withDocument(base, swapped) : right;
  const merged = await mergeDocuments({
    base,
    left,
    right,
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    date: DATE,
  });
  const outPath = join(OUT, `${path.slice(path.lastIndexOf("/") + 1)}`);
  await writeFile(outPath, merged.docx);
  const out = await parseDocxBuffer(merged.docx);
  const beforeErrors = schemaErrors(path);
  const afterErrors = schemaErrors(outPath);
  if (afterErrors > beforeErrors) return "invalid";
  semanticDiff(base.ast, left.ast, { leftLabel: "base", rightLabel: "left" });
  if (reordered) semanticDiff(base.ast, reordered.ast, { leftLabel: "base", rightLabel: "reordered" });
  await plainDocumentText(outPath, "accepted");
  await listRevisionReport(outPath);
  const acceptedPath = join(OUT, `acc-${path.slice(path.lastIndexOf("/") + 1)}`);
  const rejectedPath = join(OUT, `rej-${path.slice(path.lastIndexOf("/") + 1)}`);
  await writeRevisedCopy(outPath, acceptedPath, "accept");
  await writeRevisedCopy(outPath, rejectedPath, "reject");
  const rejectedAgain = join(OUT, `rej2-${path.slice(path.lastIndexOf("/") + 1)}`);
  await writeRevisedCopy(rejectedPath, rejectedAgain, "reject");
  const fileName = path.slice(path.lastIndexOf("/") + 1);
  const referenceIssues = await auditPackageReferences(out.file, [base.file, left.file, right.file]);
  const inherited = new Set(await auditPackageReferences(base.file));
  for (const issue of referenceIssues) {
    referenceHits.push(`${inherited.has(issue) ? "inherited" : "introduced"} ${fileName}: ${issue}`);
  }
  const issues = traceClauses(base.ast.clauses, left.ast.clauses, right.ast.clauses, out.ast.clauses);
  const before = await plainDocumentText(path, "rejected");
  const after = await plainDocumentText(outPath, "rejected");
  const second = await plainDocumentText(rejectedAgain, "rejected");
  if (before !== after || second !== after || issues.length > 0) {
    const reason = [
      before !== after ? `reject changed (${before.length} -> ${after.length})` : "",
      second !== after ? "second reject changed text" : "",
      issues.length > 0
        ? `trace ${issues.slice(0, 4).map((issue) => `${issue.reason} :: ${issue.text.slice(0, 80)}`).join(" || ")}`
        : "",
    ]
      .filter(Boolean)
      .join("; ");
    console.error(reason);
    return "wrong";
  }
  return "ok";
}

function replaceParagraph(xml: string, index: number, replacement: string): string {
  return spliceParagraphs(xml, new Map([[index, replacement]]));
}

function reorder(xml: string): string | undefined {
  const slices = sliceParagraphs(xml);
  if (slices.length < 2) return undefined;
  return spliceParagraphs(xml, new Map([[0, slices[1]!.xml], [1, slices[0]!.xml]]));
}

function schemaErrors(path: string): number {
  const dotnet = process.env.DOTNET_ROOT ? join(process.env.DOTNET_ROOT, "dotnet") : "dotnet";
  const dll = join(process.cwd(), "tools/ooxml-validate/bin/Release/net8.0/OoxmlValidate.dll");
  try {
    const log = execFileSync(dotnet, [dll, path], { encoding: "utf8" });
    return log.includes(`OK ${path}`) ? 0 : 1;
  } catch (error) {
    const stdout = typeof error === "object" && error && "stdout" in error ? String((error as { stdout?: string }).stdout ?? "") : "";
    const match = /FAIL \S+ (\d+)/.exec(stdout);
    if (match?.[1]) return Number(match[1]);
    throw error;
  }
}

async function withDocument(base: ParsedDocx, documentXml: string): Promise<ParsedDocx> {
  const file = await DocxFile.fromBuffer(await base.file.toBuffer());
  file.setText("word/document.xml", documentXml);
  return parseDocxBuffer(await file.toBuffer());
}

void main();
