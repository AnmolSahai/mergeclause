import { access, copyFile, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  auditCommentPackage,
  blameFile,
  commitPaths,
  extractParagraphPlainText,
  initRepo,
  lintFile,
  loadPlaybook,
  mergeDocuments,
  mergeFiles,
  parseDocx,
  transformXml,
  readLog,
  parseDocxBuffer,
  semanticDiffFiles,
  sliceParagraphs,
} from "mergeclause-core";
import { generateAll } from "./generate.ts";

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "mergeclause-"));
  await generateAll(root);
});

function caseDir(name: string): string {
  return join(root, name);
}

describe("02 sneaky pdf return", () => {
  it("reports the silent numeric and negation edits and ignores chrome", async () => {
    const diff = await semanticDiffFiles(
      join(caseDir("02-sneaky-pdf-return"), "msa.docx"),
      join(caseDir("02-sneaky-pdf-return"), "return.pdf"),
      true,
    );
    const liability = diff.changes.filter((change) => change.path === "3" || change.before.includes("aggregate liability") || change.after.includes("aggregate liability"));
    expect(liability).toHaveLength(1);
    expect(liability[0]?.tags).toEqual(expect.arrayContaining(["SILENT_EDIT", "NUMERIC_MUTATION", "NEGATION_FLIP"]));
    expect(liability[0]?.tags).not.toContain("DEFINED_TERM_DRIFT");
    const paths = diff.changes.map((change) => change.path);
    expect(paths).not.toContain("1");
    expect(paths).not.toContain("2");
    expect(paths).not.toContain("4");
    const blob = JSON.stringify(diff);
    expect(blob).not.toContain("NORTHWIND");
    expect(blob).not.toContain("Page 1");
    expect(blob).not.toContain("\uFB01");
    expect(blob).not.toContain("\u00AD");
  });
});

describe("03 broken cross-refs and defined terms", () => {
  it("flags drift and broken references without treating renumbering as a legal edit", async () => {
    const diff = await semanticDiffFiles(
      join(caseDir("03-broken-cross-refs"), "base.docx"),
      join(caseDir("03-broken-cross-refs"), "renumbered.docx"),
    );
    const byPath = new Map(diff.changes.map((change) => [change.path, change]));
    const definitions = diff.changes.find((change) => change.after.includes("Associated Entity"));
    expect(definitions?.tags).toEqual(expect.arrayContaining(["DEFINED_TERM_DRIFT", "SILENT_EDIT"]));
    const services = byPath.get("2.2");
    expect(services?.tags).toContain("BROKEN_CROSS_REF");
    expect(services?.tags).not.toContain("SILENT_EDIT");
    const scope = byPath.get("3.1");
    expect(scope?.tags).toContain("BROKEN_CROSS_REF");
    expect(scope?.tags).not.toContain("SILENT_EDIT");
    expect(diff.changes.some((change) => change.after === "The term is one year." || change.before.includes("The term is one year."))).toBe(false);
    expect(diff.suppressed.some((item) => item.kind === "renumber")).toBe(true);
    expect(diff.suppressed.some((item) => item.kind === "move")).toBe(true);
    expect(diff.suppressed.some((item) => item.kind === "formatting")).toBe(true);
    expect(diff.changes.some((change) => change.path === "p4" || change.before.includes("notices"))).toBe(false);
  });
});

describe("01 parallel tax and privacy merge", () => {
  it("applies both edits as tracked changes and leaves the other paragraphs byte-identical", async () => {
    const dir = caseDir("01-parallel-tax-privacy");
    const base = await parseDocx(join(dir, "base.docx"));
    const left = await parseDocx(join(dir, "tax.docx"));
    const right = await parseDocx(join(dir, "privacy.docx"));
    const merged = await mergeDocuments({
      base,
      left,
      right,
      leftAuthor: "Tax Counsel",
      rightAuthor: "Privacy Counsel",
      date: "2026-01-15T00:00:00Z",
    });
    expect(merged.conflicts).toEqual([]);
    expect(merged.revisionIdsMonotonic).toBe(true);
    expect(new Set(merged.revisionIds).size).toBe(merged.revisionIds.length);
    const out = await parseDocxBuffer(merged.docx);
    const documentXml = (await out.file.text("word/document.xml")) ?? "";
    expect(documentXml).toContain('w:author="Tax Counsel"');
    expect(documentXml).toContain('w:author="Privacy Counsel"');
    expect(documentXml).toContain("sales taxes");
    expect(documentXml).toContain("CCPA");
    for (const paraId of ["00000001", "00000002", "00000005", "00000006"]) {
      expect(merged.untouchedParaIds).toContain(paraId);
      expect(paragraphXml(out.ast, paraId)).toBe(paragraphXml(base.ast, paraId));
    }
    expect(extractParagraphPlainText(paragraphXml(out.ast, "00000003")).accepted).toContain("sales taxes");
    expect(extractParagraphPlainText(paragraphXml(out.ast, "00000004")).accepted).toContain("CCPA");
  });
});

describe("04 comments on both sides", () => {
  it("keeps the base comment and remaps colliding side comments", async () => {
    const dir = caseDir("04-comments-both-sides");
    const base = await parseDocx(join(dir, "base.docx"));
    const merged = await mergeDocuments({
      base,
      left: await parseDocx(join(dir, "left.docx")),
      right: await parseDocx(join(dir, "right.docx")),
      leftAuthor: "Tax Counsel",
      rightAuthor: "Privacy Counsel",
      date: "2026-01-15T00:00:00Z",
    });
    const out = await parseDocxBuffer(merged.docx);
    const commentsXml = (await out.file.text("word/comments.xml")) ?? "";
    const extended = (await out.file.text("word/commentsExtended.xml")) ?? "";
    const people = (await out.file.text("word/people.xml")) ?? "";
    const documentXml = (await out.file.text("word/document.xml")) ?? "";
    expect(commentsXml).toContain("Delaware is locked.");
    expect(commentsXml).toContain("Confirm tax gross-up.");
    expect(commentsXml).toContain("Add SCC reference.");
    expect(people).toContain("Base Counsel");
    expect(people).toContain("Tax Counsel");
    expect(people).toContain("Privacy Counsel");
    expect(extended.match(/w15:commentEx/g)?.length).toBe(3);
    expect(await auditMerged(out.file)).toEqual([]);
    expect(paragraphXml(out.ast, "00000021")).toBe(paragraphXml(base.ast, "00000021"));
    expect(paragraphXml(out.ast, "00000023")).toBe(paragraphXml(base.ast, "00000023"));
    expect(paragraphXml(out.ast, "00000024")).toBe(paragraphXml(base.ast, "00000024"));
    expect(documentXml).toContain("sales taxes");
    const taxId = /<w:comment\b[^>]*w:id="([^"]+)"[^>]*w:author="Tax Counsel"/.exec(commentsXml)?.[1] ?? "";
    const tax = paragraphXml(out.ast, "00000025");
    expect(tax.indexOf(`commentRangeStart w:id="${taxId}"`)).toBeGreaterThan(-1);
    expect(tax.indexOf(`commentRangeStart w:id="${taxId}"`)).toBeLessThan(tax.indexOf("5. Taxes"));
    expect(tax.indexOf("sales taxes")).toBeLessThan(tax.indexOf(`commentRangeEnd w:id="${taxId}"`));
    expect(tax).not.toContain("Fees are");
    const accepted = transformXml(documentXml, "accept");
    const rejected = transformXml(documentXml, "reject");
    expect(extractParagraphPlainText(paragraphById(accepted, "00000025")).accepted).toContain("sales taxes");
    expect(extractParagraphPlainText(paragraphById(rejected, "00000025")).accepted).toBe(
      "5. Taxes. Each party bears its own taxes.",
    );
    expect(paragraphById(accepted, "00000025")).toContain(`commentRangeStart w:id="${taxId}"`);
    expect(paragraphById(rejected, "00000025")).toContain(`commentRangeStart w:id="${taxId}"`);
    expect(paragraphById(accepted, "00000021")).not.toContain("commentRangeStart");
    expect(paragraphById(rejected, "00000021")).not.toContain("commentRangeStart");
  });
});

describe("05 nested numbering and escaped text", () => {
  it("preserves numbering and escapes markup while editing one clause from each side", async () => {
    const dir = caseDir("05-nested-numbering");
    const base = await parseDocx(join(dir, "base.docx"));
    const merged = await mergeDocuments({
      base,
      left: await parseDocx(join(dir, "left.docx")),
      right: await parseDocx(join(dir, "right.docx")),
      leftAuthor: "Left Counsel",
      rightAuthor: "Right Counsel",
      date: "2026-01-15T00:00:00Z",
    });
    const out = await parseDocxBuffer(merged.docx);
    expect(merged.conflicts).toEqual([]);
    expect(base.ast.clauses.find((clause) => clause.paraId === "00000061")?.text).toBe("Definitions");
    expect(base.ast.clauses.find((clause) => clause.paraId === "00000064")?.text).toBe("Wholly owned subsidiaries qualify.");
    expect(paragraphXml(base.ast, "00000061")).not.toContain(">1. Definitions<");
    expect(paragraphXml(base.ast, "00000064")).not.toContain("(i)");
    expect(paragraphXml(base.ast, "00000065")).not.toContain("(ii)");
    for (const paraId of ["00000061", "00000062", "00000063", "00000064"]) {
      expect(paragraphXml(out.ast, paraId)).toBe(paragraphXml(base.ast, paraId));
    }
    const edited = paragraphXml(out.ast, "00000065");
    expect(edited).toContain('w:ilvl w:val="3"');
    expect(edited).toContain('w:numId w:val="1"');
    expect(extractParagraphPlainText(edited).accepted).toContain("board control");
    const escaped = paragraphXml(out.ast, "00000066");
    expect(escaped).toContain("R&amp;D &lt;core&gt;");
    expect(escaped).not.toContain("<core>");
    expect(extractParagraphPlainText(escaped).accepted).toContain("R&D <core> professional services");
    expect(out.ast.clauses.find((clause) => clause.paraId === "00000065")?.numbering?.label).toBe("1.1(a)(ii)");
  });
});

describe("06 pre-existing tracked change", () => {
  it("leaves the existing revision byte-identical and allocates later ids", async () => {
    const dir = caseDir("06-preexisting-tracked-change");
    const base = await parseDocx(join(dir, "base.docx"));
    const merged = await mergeDocuments({
      base,
      left: await parseDocx(join(dir, "left.docx")),
      right: await parseDocx(join(dir, "right.docx")),
      leftAuthor: "Left",
      rightAuthor: "Notice Counsel",
      date: "2026-01-15T00:00:00Z",
    });
    const out = await parseDocxBuffer(merged.docx);
    expect(paragraphXml(out.ast, "00000031")).toBe(paragraphXml(base.ast, "00000031"));
    expect(merged.revisionIds).toEqual([1, 2, 3, 4]);
    expect(merged.revisionIdsMonotonic).toBe(true);
    const documentXml = (await out.file.text("word/document.xml")) ?? "";
    expect(documentXml).toContain('w:author="Notice Counsel"');
    expect(extractParagraphPlainText(paragraphXml(out.ast, "00000032")).accepted).toContain("10 days");
  });
});

describe("07 overlapping edits", () => {
  it("writes a margin comment and conflicts.json, then can take the left side", async () => {
    const dir = caseDir("07-overlap-conflict");
    const base = await parseDocx(join(dir, "base.docx"));
    const left = await parseDocx(join(dir, "left.docx"));
    const right = await parseDocx(join(dir, "right.docx"));
    const merged = await mergeDocuments({
      base,
      left,
      right,
      leftAuthor: "Left Counsel",
      rightAuthor: "Right Counsel",
      date: "2026-01-15T00:00:00Z",
    });
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.conflicts[0]?.path).toBe("2");
    expect(merged.conflicts[0]?.label).toBe("2. Liability");
    expect(merged.conflicts[0]?.leftText).toContain("eighteen (18)");
    expect(merged.conflicts[0]?.rightText).toContain("six (6)");
    const out = await parseDocxBuffer(merged.docx);
    const commentsXml = (await out.file.text("word/comments.xml")) ?? "";
    expect(commentsXml).toContain("eighteen (18)");
    expect(commentsXml).toContain("six (6)");
    expect(commentsXml).not.toContain("..");
    expect(commentsXml).toContain("both sides edited 2. Liability.");
    expect(commentsXml).toContain(
      "Left Counsel proposed: 2. Liability. Liability shall not exceed eighteen (18) months of fees. Right Counsel proposed: 2. Liability. Liability shall not exceed six (6) months of fees.",
    );
    expect(await auditMerged(out.file)).toEqual([]);
    expect(extractParagraphPlainText(paragraphXml(out.ast, "00000072")).accepted).toContain("twelve (12)");
    expect(paragraphXml(out.ast, "00000071")).toBe(paragraphXml(base.ast, "00000071"));
    const resolved = await mergeDocuments({
      base,
      left,
      right,
      leftAuthor: "Left Counsel",
      rightAuthor: "Right Counsel",
      date: "2026-01-15T00:00:00Z",
      resolutions: { "1": "left" },
    });
    expect(resolved.conflicts).toEqual([]);
    const resolvedDoc = await parseDocxBuffer(resolved.docx);
    expect(extractParagraphPlainText(paragraphXml(resolvedDoc.ast, "00000072")).accepted).toContain("eighteen (18)");
  });
});

describe("playbook", () => {
  it("passes a clean contract and reports deterministic violations", async () => {
    const rules = fileURLToPath(new URL("./playbook.yaml", import.meta.url));
    const clean = await lintFile(join(caseDir("08-playbook"), "clean.docx"), rules);
    expect(clean).toEqual([]);
    const violations = await lintFile(join(caseDir("08-playbook"), "violations.docx"), rules);
    expect(violations.map((violation) => violation.ruleId)).toEqual([
      "dangling-ref:9.9",
      "governing-law",
      "liability-months",
      "undefined-term:Indemnified Party",
    ]);
    const playbook = await loadPlaybook(rules);
    expect(playbook.version).toBe(1);
  });
});

describe("repository", () => {
  it("commits, logs, and blames clauses", async () => {
    const repo = await mkdtemp(join(tmpdir(), "mergeclause-repo-"));
    await initRepo(repo);
    const baseFile = join(caseDir("01-parallel-tax-privacy"), "base.docx");
    const taxFile = join(caseDir("01-parallel-tax-privacy"), "tax.docx");
    await commitPaths(repo, {
      message: "baseline",
      author: "ada",
      timestamp: "2026-01-15T00:00:00.000Z",
      files: [await copyInto(repo, baseFile)],
    });
    const first = await readStored(repo, "contract.docx");
    expect(first.byteLength).toBeGreaterThan(100);
    await commitPaths(repo, {
      message: "tax edit",
      author: "ada",
      timestamp: "2026-01-16T00:00:00.000Z",
      files: [await copyInto(repo, taxFile)],
    });
    const log = await readLog(repo);
    expect(log.map((entry) => entry.message)).toEqual(["tax edit", "baseline"]);
    const blame = await blameFile(repo, "contract.docx");
    const taxes = blame.find((entry) => entry.text.includes("sales taxes"));
    const services = blame.find((entry) => entry.path === "1");
    expect(taxes?.message).toBe("tax edit");
    expect(services?.message).toBe("baseline");
    await expect(access(join(repo, ".mergeclause", "HEAD"))).resolves.toBeUndefined();
  });
});

describe("09 real-world MSA", () => {
  const dir = join(process.cwd(), "torture-tests/09-real-world-msa");

  it("merges dropped-in Word files without regenerating them", async () => {
    const base = await parseDocx(join(dir, "base.docx"));
    const started = performance.now();
    const merged = await mergeDocuments({
      base,
      left: await parseDocx(join(dir, "left.docx")),
      right: await parseDocx(join(dir, "right.docx")),
      leftAuthor: "Tax Counsel",
      rightAuthor: "Privacy Counsel",
      date: "2026-01-15T00:00:00Z",
    });
    const mergeMs = performance.now() - started;
    expect(merged.conflicts).toHaveLength(1);
    expect(merged.conflicts[0]?.path).toBe("p19");
    expect(merged.conflicts[0]?.label).toBe('"Customer may access the Cloud Service for a limited [fill in…"');
    expect(merged.conflicts[0]?.leftText).toContain("30 days");
    expect(merged.conflicts[0]?.rightText).toContain("90 days");
    const out = await parseDocxBuffer(merged.docx);
    const commentsXml = (await out.file.text("word/comments.xml")) ?? "";
    expect(commentsXml).toContain('both sides edited "Customer may access the Cloud Service for a limited [fill in…".');
    expect(commentsXml).not.toContain("both sides edited p19");
    const taxes = out.ast.clauses.find((clause) => clause.text.includes("similar charges"));
    const taxesXml = taxes?.rawXml ?? "";
    expect(taxesXml).toContain(">and levies</w:delText>");
    expect(taxesXml).toContain(">levies, and similar charges</w:t>");
    expect(taxesXml).not.toContain(">levi</w:t>");
    expect(taxesXml).not.toContain(">charg</w:t>");
    expect(taxesXml).not.toContain(">es, and similar charg</w:t>");
    expect(await auditMerged(out.file)).toEqual([]);
    const documentXml = (await out.file.text("word/document.xml")) ?? "";
    expect(documentXml).toContain('w:author="Tax Counsel"');
    expect(documentXml).toContain('w:author="Privacy Counsel"');
    expect(out.ast.clauses.some((clause) => clause.text.includes("similar charges"))).toBe(true);
    expect(out.ast.clauses.some((clause) => clause.text.includes("privacy addendum"))).toBe(true);
    const baseByPara = paragraphOccurrences(base.ast.clauses);
    const outByPara = paragraphOccurrences(out.ast.clauses);
    let identical = 0;
    let edited = 0;
    for (const [key, clause] of baseByPara) {
      const next = outByPara.get(key);
      if (!next?.rawXml) throw new Error(`missing paragraph ${key}`);
      if (next.rawXml === clause.rawXml) identical += 1;
      else {
        edited += 1;
        if (clause.rawXml?.includes("w:rsid")) expect(next?.rawXml).toContain("w:rsid");
      }
    }
    expect(identical).toBeGreaterThan(300);
    expect(edited).toBe(3);
    const diffStarted = performance.now();
    const diff = await semanticDiffFiles(join(dir, "base.docx"), join(dir, "left.docx"));
    const diffMs = performance.now() - diffStarted;
    expect(diff.changes.length).toBeGreaterThan(0);
    process.stdout.write(
      `case 09 merge ${mergeMs.toFixed(1)} ms, semantic diff base->left ${diffMs.toFixed(1)} ms, paragraphs identical ${identical}, edited ${edited}, semantic changes ${diff.changes.length}\n`,
    );
  });
});

describe("merge files writer", () => {
  it("writes the docx and a conflicts file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mergeclause-out-"));
    const result = await mergeFiles({
      basePath: join(caseDir("07-overlap-conflict"), "base.docx"),
      leftPath: join(caseDir("07-overlap-conflict"), "left.docx"),
      rightPath: join(caseDir("07-overlap-conflict"), "right.docx"),
      outPath: join(dir, "merged.docx"),
      conflictsPath: join(dir, "conflicts.json"),
      leftAuthor: "Left Counsel",
      rightAuthor: "Right Counsel",
      date: "2026-01-15T00:00:00Z",
    });
    expect(result.conflicts).toHaveLength(1);
    const conflicts = JSON.parse(await readFile(join(dir, "conflicts.json"), "utf8")) as { conflicts: unknown[] };
    expect(conflicts.conflicts).toHaveLength(1);
    const bytes = await readFile(join(dir, "merged.docx"));
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
  });
});

function paragraphOccurrences(
  clauses: Array<{ paraId?: string; rawXml?: string }>,
): Map<string, { paraId?: string; rawXml?: string }> {
  const seen = new Map<string, number>();
  const out = new Map<string, { paraId?: string; rawXml?: string }>();
  for (const clause of clauses) {
    if (!clause.paraId) continue;
    const n = seen.get(clause.paraId) ?? 0;
    seen.set(clause.paraId, n + 1);
    out.set(`${clause.paraId}#${n}`, clause);
  }
  return out;
}

function paragraphById(xml: string, paraId: string): string {
  const slice = sliceParagraphs(xml).find((paragraph) => paragraph.paraId === paraId);
  if (!slice) throw new Error(`missing paragraph ${paraId}`);
  return slice.xml;
}

function paragraphXml(ast: { clauses: Array<{ paraId?: string; rawXml?: string }> }, paraId: string): string {
  const clause = ast.clauses.find((item) => item.paraId === paraId);
  if (!clause?.rawXml) throw new Error(`missing paragraph ${paraId}`);
  return clause.rawXml;
}

async function auditMerged(file: { text(path: string): Promise<string | undefined> }): Promise<string[]> {
  const part = async (path: string): Promise<string> => (await file.text(path)) ?? "";
  return auditCommentPackage({
    documentXml: await part("word/document.xml"),
    commentsXml: await part("word/comments.xml"),
    commentsExtendedXml: await part("word/commentsExtended.xml"),
    commentsIdsXml: await part("word/commentsIds.xml"),
    commentsExtensibleXml: await part("word/commentsExtensible.xml"),
    peopleXml: await part("word/people.xml"),
    contentTypesXml: await part("[Content_Types].xml"),
    relsXml: await part("word/_rels/document.xml.rels"),
  });
}

async function copyInto(repo: string, source: string): Promise<string> {
  const target = join(repo, "contract.docx");
  await copyFile(source, target);
  return target;
}

async function readStored(repo: string, name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(repo, name)));
}
