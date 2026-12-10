import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { validateDocx } from "./validate-docx.js";
import { diffText } from "../src/diff/token-diff.js";
import { semanticDiff } from "../src/diff/semantic.js";
import { mergeDocuments } from "../src/merge/three-way.js";
import { plainDocumentText, traceClauses, transformXml } from "../src/merge/revisions.js";
import { auditPackageReferences } from "../src/ooxml/package-refs.js";
import { extractParagraphPlainText } from "../src/ooxml/paragraphs.js";
import { parseDocxBuffer, type ParsedDocx } from "../src/parsers/docx-parser.js";
import { main } from "../../cli/src/index.js";
import { adversarialCases, type AdversarialCase } from "../../../torture-tests/adversarial.ts";

const DATE = "2026-01-15T00:00:00Z";
let cases: AdversarialCase[] = [];
let root = "";

beforeAll(async () => {
  cases = await adversarialCases();
  root = await mkdtemp(join(tmpdir(), "mergeclause-adv-"));
  for (const item of cases) {
    const dir = join(root, item.name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "base.docx"), item.base);
    await writeFile(join(dir, "left.docx"), item.left);
    await writeFile(join(dir, "right.docx"), item.right);
  }
});

describe("adversarial corpus", () => {
  it("flags same-sentence overlap and does not invent a third wording", async () => {
    const merged = await run("10-sentence-overlap");
    expect(merged.result.conflicts).toHaveLength(1);
    const xml = await xmlOf(merged.out);
    const text = extractParagraphPlainText(xml).accepted;
    expect(text).toBe("The fee is two percent. The term is one year.");
    expect(text).not.toContain("two hundred and fifty");
    expect(text).not.toContain("hundred fifty");
    expect(xml).not.toContain("two hundred and fifty");
  });

  it("merges different sentences in one paragraph under each author", async () => {
    const merged = await run("11-sentence-split");
    expect(merged.result.conflicts).toEqual([]);
    const text = extractParagraphPlainText(await xmlOf(merged.out)).accepted;
    expect(text).toBe("The fee is fifty percent. The term is two years.");
    const xml = await xmlOf(merged.out);
    expect(xml).toContain('w:author="Left Counsel"');
    expect(xml).toContain('w:author="Right Counsel"');
  });

  it("keeps an earlier reviewer's revision when the same paragraph is edited", async () => {
    const xml = await xmlOf((await run("12-preexisting-edit")).out);
    expect(xml).toContain('w:author="Original Author"');
    expect(xml).toContain("2026-01-10T08:30:00Z");
    expect(xml).toContain('w16du:dateUtc="2026-01-10T08:30:00Z"');
    expect(xml).toContain("$10,000");
    expect(xml).toContain(">month<");
    expect(xml).toContain(">year<");
    expect(xml).toMatch(/w:date="\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z"/);
  });

  it("keeps nested deletions and move markup valid", async () => {
    const xml = await xmlOf((await run("13-nested-move")).out);
    expect(xml).toContain('w:author="Ann"');
    expect(xml).toContain('w16du:dateUtc="2026-01-10T00:00:00Z"');
    expect(xml).toMatch(/<w:ins\b[^>]*>[\s\S]*<w:del\b[\s\S]*<\/w:del>[\s\S]*<\/w:ins>/);
    expect(xml).toMatch(/<w:moveFrom\b[^>]*>[\s\S]*<w:delText[^>]*>moved<\/w:delText>/);
    expect(xml).toContain("extra");
  });

  it("does not mark unmoved clauses as moved when another clause moves", async () => {
    const item = cases.find((entry) => entry.name === "14-move-insert");
    if (!item) throw new Error("missing case");
    const base = await parseDocxBuffer(item.base);
    const left = await parseDocxBuffer(item.left);
    const diff = semanticDiff(base.ast, left.ast, { leftLabel: "base", rightLabel: "left" });
    const movedPaths = [...diff.changes, ...diff.suppressed].filter((entry) => ("moved" in entry ? entry.moved : entry.kind === "move"));
    const movedText = movedPaths.map((entry) => ("detail" in entry ? entry.detail : `${entry.before}->${entry.after}`)).join("\n");
    expect(movedText).not.toContain("Alpha");
    expect(movedText).not.toContain("Beta");
    const merged = await run("14-move-insert");
    const out = merged.out;
    expect(paragraph(out, "000000E1")).toBe(paragraph(base, "000000E1"));
    expect(paragraph(out, "000000E2")).toBe(paragraph(base, "000000E2"));
    expect(paragraph(out, "000000E3")).toBe(paragraph(base, "000000E3"));
    expect(out.ast.clauses.some((clause) => clause.text.includes("Delta is new."))).toBe(true);
  });

  it("does not duplicate comments that both sides already carry", async () => {
    const merged = await run("15-comment-dedupe");
    expect(merged.out.ast.comments).toHaveLength(5);
    const texts = merged.out.ast.comments.map((comment) => comment.text);
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts).toContain("Same new note on fees.");
  });

  it("does not mark later numbered items as moved or changed", async () => {
    const item = cases.find((entry) => entry.name === "16-numbered");
    if (!item) throw new Error("missing case");
    const base = await parseDocxBuffer(item.base);
    const left = await parseDocxBuffer(item.left);
    const diff = semanticDiff(base.ast, left.ast, { leftLabel: "base", rightLabel: "left", semantic: true });
    expect(diff.changes.map((change) => change.before)).toEqual(["Alpha"]);
    expect(diff.suppressed.filter((entry) => entry.kind === "move")).toEqual([]);
    const merged = await run("16-numbered");
    expect(paragraph(merged.out, "00000A62")).toBe(paragraph(base, "00000A62"));
    expect(paragraph(merged.out, "00000A63")).toBe(paragraph(base, "00000A63"));
    const deleted = paragraph(merged.out, "00000A61");
    expect(deleted).toMatch(/<w:pPr>[\s\S]*<w:rPr>[\s\S]*<w:del\b/);
  });

  it("keeps tabs and breaks as elements and reject does not duplicate them", async () => {
    const merged = await run("17-tabs");
    const xml = await xmlOf(merged.out);
    expect(xml.match(/<w:tab\b/g)).toHaveLength(1);
    expect(xml.match(/<w:br\b/g)).toHaveLength(1);
    expect(xml).not.toMatch(/<w:del\b[\s\S]*<w:tab\b/);
    const rejected = transformXml(xml, "reject");
    expect(rejected.match(/<w:tab\b/g)).toHaveLength(1);
    expect(rejected.match(/<w:br\b/g)).toHaveLength(1);
    expect(extractParagraphPlainText(rejected).accepted).toBe("Hello\tworld\nnext");
  });

  it("preserves fields, images, controls, headers, footers, and footnotes", async () => {
    const merged = await run("18-fields-parts");
    const out = merged.out;
    const document = (await out.file.text("word/document.xml")) ?? "";
    expect(document.match(/<w:fldChar\b[^>]*w:fldCharType="end"/g)).toHaveLength(1);
    expect(document).toContain('w:author="Ann"');
    expect(document).toContain('w16du:dateUtc="2026-01-10T00:00:00Z"');
    expect(document).toContain("<w:drawing");
    expect(document).toContain("<w:sdt");
    expect(document).toContain("<w:customXml");
    expect(document).toContain(">Read<");
    expect(document).toContain(">Mark<");
    const header = (await out.file.text("word/header1.xml")) ?? "";
    const footer = (await out.file.text("word/footer1.xml")) ?? "";
    const notes = (await out.file.text("word/footnotes.xml")) ?? "";
    expect(extractParagraphPlainText(header).accepted).toContain("Header fee changed");
    expect(footer).toContain("Footer page.");
    expect(extractParagraphPlainText(notes).accepted).toContain("Footnote text changed");
    expect(document).toContain("<w:headerReference");
    expect(document).toContain("<w:footerReference");
    expect(document).toContain("<w:footnoteReference");
    expect(document).toContain('<w:bookmarkStart w:id="1" w:name="bookmark"/>');
    expect(document).toContain('<w:bookmarkEnd w:id="1"/>');
    expect(document.match(/<w:fldChar\b[^>]*w:fldCharType="end"/g)).toHaveLength(1);
    const accepted = transformXml(document, "accept");
    const rejected = transformXml(document, "reject");
    expect(accepted.match(/<w:fldChar\b[^>]*w:fldCharType="end"/g)).toHaveLength(1);
    expect(rejected.match(/<w:fldChar\b[^>]*w:fldCharType="begin"/g)).toHaveLength(1);
    expect(accepted).toContain("<w:drawing");
    expect(accepted).toContain("<w:sdt");
    expect(rejected).toContain("<w:drawing");
    expect(rejected).toContain("<w:sdt");
    expect(merged.result.warnings).toContain("output contains w:customXml; Word will strip the wrapper and keep the contents");
    expect(merged.result.warnings.join("\n")).not.toMatch(/abort|corrupt/i);
    expect(await auditPackageReferences(merged.out.file, await sides("18-fields-parts"))).toEqual([]);
  });

  it("keeps referenced headers, footers, footnotes, and a bookmark target", async () => {
    const merged = await run("21-referenced-parts");
    const document = (await merged.out.file.text("word/document.xml")) ?? "";
    expect(document).toContain("<w:headerReference");
    expect(document).toContain("<w:footerReference");
    expect(document).toContain("<w:footnoteReference");
    expect(document).toContain('w:name="bookmark"');
    expect(extractParagraphPlainText((await merged.out.file.text("word/header1.xml")) ?? "").accepted).toContain(
      "Header fee changed",
    );
    expect(extractParagraphPlainText((await merged.out.file.text("word/footnotes.xml")) ?? "").accepted).toContain(
      "Footnote text changed",
    );
    expect(await auditPackageReferences(merged.out.file, await sides("21-referenced-parts"))).toEqual([]);
  });

  it("edits table cells without deleting the wrong paragraph or a new row's neighbors", async () => {
    const merged = await run("19-tables");
    const xml = await xmlOf(merged.out);
    const text = extractParagraphPlainText(xml).accepted;
    expect(text).toContain("Cell alpha revised");
    expect(text).toContain("Cell beta revised");
    expect(xml).toContain("After the table. Remove me not.");
    expect(xml).toContain("Cell new");
    expect(xml).toMatch(/<w:trPr>[\s\S]*<w:ins\b/);
    const rejected = transformXml(xml, "reject");
    expect(rejected).not.toMatch(/<w:ins\b/);
    expect(extractParagraphPlainText(rejected).accepted).toContain("Before the table.");
    expect(extractParagraphPlainText(rejected).accepted).toContain("Cell alpha");
    expect(extractParagraphPlainText(rejected).accepted).not.toContain("Cell new");
  });

  it("marks a deleted paragraph's mark so accept leaves no empty paragraph", async () => {
    const merged = await run("20-paragraph-mark");
    const xml = await xmlOf(merged.out);
    expect(xml).toMatch(/<w:pPr>[\s\S]*<w:del\b/);
    const accepted = transformXml(xml, "accept");
    expect(extractParagraphPlainText(accepted).accepted).toBe("Keep this.");
    expect(accepted.match(/<w:p\b/g)).toHaveLength(1);
    const rejected = transformXml(xml, "reject");
    expect(extractParagraphPlainText(rejected).accepted).toContain("Delete this paragraph.");
  });

  it("diffs CJK at character granularity", () => {
    const hunks = diffText("供应商应当在三十日内交付完整的系统。", "供应商应当在十五日内交付完整的系统。");
    const deleted = hunks.filter((hunk) => hunk.op === "delete").map((hunk) => hunk.text).join("");
    expect(deleted.length).toBeLessThan(8);
    expect(hunks.some((hunk) => hunk.op === "equal" && hunk.text.includes("供应商"))).toBe(true);
    expect(hunks.some((hunk) => hunk.op === "equal" && hunk.text.includes("交付"))).toBe(true);
  });

  it("warns on unsupported math and still merges the other paragraph", async () => {
    const merged = await run("22-unsupported");
    const xml = await xmlOf(merged.out);
    expect(xml).toContain("> changed<");
    expect(xml).toContain("<m:oMath");
    expect(xml).toContain(">x</m:t>");
    expect(merged.result.warnings.some((warning) => /unsupported/i.test(warning))).toBe(true);
  });

  it("does not give a boundary insertion the previous run's bold formatting", async () => {
    const { rewriteParagraphText } = await import("../src/merge/run-edit.js");
    const xml = rewriteParagraphText(
      `<w:p w14:paraId="00000001"><w:r><w:rPr><w:b/></w:rPr><w:t>Title</w:t></w:r><w:r><w:t xml:space="preserve"> body</w:t></w:r></w:p>`,
      "Title extra body",
      "Left Counsel",
      DATE,
    );
    const ins = /<w:ins\b[\s\S]*?<\/w:ins>/.exec(xml)?.[0] ?? "";
    expect(ins).toContain("extra");
    expect(ins).not.toContain("<w:b");
  });

  it("runs each case through diff and the CLI", async () => {
    for (const item of cases) {
      const dir = join(root, item.name);
      const base = await parseDocxBuffer(item.base);
      const left = await parseDocxBuffer(item.left);
      semanticDiff(base.ast, left.ast, { leftLabel: "base", rightLabel: "left" });
      const code = await main(
        [
          "merge",
          "--base",
          join(dir, "base.docx"),
          "--left",
          join(dir, "left.docx"),
          "--right",
          join(dir, "right.docx"),
          "--out",
          join(dir, "cli.docx"),
          "--conflicts",
          join(dir, "conflicts.json"),
          "--left-author",
          item.leftAuthor,
          "--right-author",
          item.rightAuthor,
        ],
        { stdout: () => undefined, stderr: () => undefined },
      );
      expect(code === 0 || code === 2).toBe(true);
      const accepted = await plainDocumentText(join(dir, "cli.docx"), "accepted");
      const rejected = await plainDocumentText(join(dir, "cli.docx"), "rejected");
      expect(rejected.length).toBeGreaterThan(0);
      expect(accepted.length).toBeGreaterThan(0);
    }
  });

  it("passes the Open XML SDK validator", async () => {
    const files: string[] = [];
    for (const item of cases) {
      const merged = await run(item.name);
      const path = join(root, item.name, "merged.docx");
      await writeFile(path, merged.result.docx);
      files.push(path);
      const issues = traceClauses(
        (await parseDocxBuffer(item.base)).ast.clauses,
        (await parseDocxBuffer(item.left)).ast.clauses,
        (await parseDocxBuffer(item.right)).ast.clauses,
        merged.out.ast.clauses,
      );
      expect(issues, item.name).toEqual([]);
    }
    const log = await validateDocx(files);
    expect(log).not.toContain("FAIL");
    for (const file of files) expect(log).toContain(`OK ${file}`);
  });

  it("merges a few hundred revisions without a pathological stall", async () => {
    const count = 240;
    const paragraph = (id: string, text: string) => ({ paraId: id, text });
    const baseParas = Array.from({ length: count }, (_, index) => paragraph(idOf(index), `Clause ${index} keeps its original wording for the agreement.`));
    const leftParas = baseParas.map((item, index) => (index % 2 === 0 ? { ...item, text: `${item.text} Left edit ${index}.` } : item));
    const rightParas = baseParas.map((item, index) => (index % 2 === 1 ? { ...item, text: `${item.text} Right edit ${index}.` } : item));
    const [base, left, right] = await Promise.all([
      parseDocxBuffer(await buildSimple(baseParas)),
      parseDocxBuffer(await buildSimple(leftParas)),
      parseDocxBuffer(await buildSimple(rightParas)),
    ]);
    const started = performance.now();
    const before = process.memoryUsage().heapUsed;
    const merged = await mergeDocuments({ base, left, right, leftAuthor: "Left Counsel", rightAuthor: "Right Counsel", date: DATE });
    const elapsed = performance.now() - started;
    const heap = process.memoryUsage().heapUsed - before;
    expect(merged.conflicts).toEqual([]);
    expect(new Set(merged.revisionIds).size).toBe(merged.revisionIds.length);
    expect(elapsed).toBeLessThan(8_000);
    expect(heap).toBeLessThan(200 * 1024 * 1024);
    process.stdout.write(`large merge ${count} paragraphs ${elapsed.toFixed(0)} ms, heap delta ${(heap / 1024 / 1024).toFixed(1)} MB\n`);
  });
});

async function run(name: string): Promise<{ result: Awaited<ReturnType<typeof mergeDocuments>>; out: ParsedDocx }> {
  const item = cases.find((entry) => entry.name === name);
  if (!item) throw new Error(`missing ${name}`);
  const result = await mergeDocuments({
    base: await parseDocxBuffer(item.base),
    left: await parseDocxBuffer(item.left),
    right: await parseDocxBuffer(item.right),
    leftAuthor: item.leftAuthor,
    rightAuthor: item.rightAuthor,
    date: DATE,
  });
  return { result, out: await parseDocxBuffer(result.docx) };
}

async function sides(name: string): Promise<[ParsedDocx["file"], ParsedDocx["file"], ParsedDocx["file"]]> {
  const item = cases.find((entry) => entry.name === name);
  if (!item) throw new Error(`missing ${name}`);
  const [base, left, right] = await Promise.all([
    parseDocxBuffer(item.base),
    parseDocxBuffer(item.left),
    parseDocxBuffer(item.right),
  ]);
  return [base.file, left.file, right.file];
}

async function xmlOf(doc: ParsedDocx): Promise<string> {
  return (await doc.file.text("word/document.xml")) ?? "";
}

function paragraph(doc: ParsedDocx, paraId: string): string {
  return doc.ast.clauses.find((clause) => clause.paraId === paraId)?.rawXml ?? "";
}

function idOf(index: number): string {
  return index.toString(16).toUpperCase().padStart(8, "0");
}

async function buildSimple(paragraphs: Array<{ paraId: string; text: string }>): Promise<Uint8Array> {
  const { buildDocx } = await import("../src/ooxml/build-docx.js");
  return buildDocx({ paragraphs });
}
