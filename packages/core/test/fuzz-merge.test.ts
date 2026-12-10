import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildDocx, type DocxParagraphInput } from "../src/ooxml/build-docx.js";
import { extractParagraphPlainText, sliceParagraphs } from "../src/ooxml/paragraphs.js";
import { mergeDocuments } from "../src/merge/three-way.js";
import { traceClauses, transformXml } from "../src/merge/revisions.js";
import { parseDocxBuffer } from "../src/parsers/docx-parser.js";
import { collectRevisionIds } from "../src/ooxml/revision-ids.js";

const DATE = "2026-01-15T00:00:00Z";
const WORDS = ["alpha", "beta", "fee", "term", "party", "notice", "vendor", "report", "shall", "deliver", "thirty", "within", "days"];

describe("fuzz merge invariants", () => {
  it("holds for seeded random edits", async () => {
    const samples: Uint8Array[] = [];
    await fc.assert(
      fc.asyncProperty(docArb, editArb, editArb, async (baseTexts, leftEdits, rightEdits) => {
        const baseParas = paragraphs(baseTexts);
        const leftParas = paragraphs(applyEdits(baseTexts, leftEdits));
        const rightParas = paragraphs(applyEdits(baseTexts, rightEdits));
        const comments = [
          {
            id: "0",
            author: "Ada",
            date: DATE,
            text: "Keep this note.",
            paraId: "0000A001",
          },
        ];
        const withComment = (paras: DocxParagraphInput[]): DocxParagraphInput[] =>
          paras.map((paragraph, index) => (index === 0 ? { ...paragraph, commentIds: ["0"] } : paragraph));
        const [base, left, right] = await Promise.all([
          parseDocxBuffer(await buildDocx({ paragraphs: withComment(baseParas), comments })),
          parseDocxBuffer(await buildDocx({ paragraphs: withComment(leftParas), comments })),
          parseDocxBuffer(await buildDocx({ paragraphs: withComment(rightParas), comments })),
        ]);
        const merged = await mergeDocuments({
          base,
          left,
          right,
          leftAuthor: "Left Counsel",
          rightAuthor: "Right Counsel",
          date: DATE,
        });
        const out = await parseDocxBuffer(merged.docx);
        const document = (await out.file.text("word/document.xml")) ?? "";
        const ids = collectRevisionIds(document);
        expect(new Set(ids).size).toBe(ids.length);
        const rejected = paragraphText(transformXml(document, "reject"));
        expect(rejected).toBe(base.ast.clauses.map((clause) => clause.text).join("\n"));
        const identical = await mergeDocuments({
          base,
          left,
          right: left,
          leftAuthor: "Left Counsel",
          rightAuthor: "Right Counsel",
          date: DATE,
        });
        const oneSided = await mergeDocuments({
          base,
          left,
          right: base,
          leftAuthor: "Left Counsel",
          rightAuthor: "Right Counsel",
          date: DATE,
        });
        const identicalText = paragraphText(transformXml((await (await parseDocxBuffer(identical.docx)).file.text("word/document.xml")) ?? "", "accept"));
        const oneSidedText = paragraphText(transformXml((await (await parseDocxBuffer(oneSided.docx)).file.text("word/document.xml")) ?? "", "accept"));
        expect(identicalText).toBe(oneSidedText);
        expect(traceClauses(base.ast.clauses, left.ast.clauses, right.ast.clauses, out.ast.clauses)).toEqual([]);
        expect(out.ast.comments.filter((comment) => comment.author === "Ada")).toHaveLength(1);
        if (samples.length < 4) samples.push(merged.docx);
      }),
      { seed: 20261215, numRuns: 20, endOnFailure: true },
    );
    const dir = await mkdtemp(join(tmpdir(), "mergeclause-fuzz-"));
    const files = await Promise.all(
      samples.map(async (bytes, index) => {
        const path = join(dir, `${index}.docx`);
        await writeFile(path, bytes);
        return path;
      }),
    );
    const dotnet = process.env.DOTNET_ROOT ? join(process.env.DOTNET_ROOT, "dotnet") : "dotnet";
    const log = execFileSync(dotnet, ["run", "--project", "tools/ooxml-validate", "-c", "Release", "--", ...files], {
      encoding: "utf8",
    });
    for (const file of files) expect(log).toContain(`OK ${file}`);
  }, 120_000);
});

const docArb = fc.array(
  fc.array(fc.constantFrom(...WORDS), { minLength: 4, maxLength: 8 }).map((words) => `${words.join(" ")}.`),
  { minLength: 2, maxLength: 5 },
);

const editArb = fc.array(
  fc.record({
    index: fc.integer({ min: 0, max: 4 }),
    kind: fc.constantFrom("replace", "delete", "insert"),
    word: fc.constantFrom(...WORDS),
  }),
  { maxLength: 3 },
);

function applyEdits(
  texts: readonly string[],
  edits: readonly { index: number; kind: string; word: string }[],
): string[] {
  const next = [...texts];
  for (const edit of edits) {
    const index = edit.index % Math.max(next.length, 1);
    if (edit.kind === "delete" && next.length > 1) {
      next.splice(index, 1);
      continue;
    }
    if (edit.kind === "insert") {
      next.splice(index, 0, `${edit.word} is added here.`);
      continue;
    }
    const current = next[index] ?? "";
    next[index] = current.replace(/\.$/, ` ${edit.word}.`);
  }
  return next;
}

function paragraphs(texts: readonly string[]): DocxParagraphInput[] {
  return texts.map((text, index) => ({ paraId: (index + 1).toString(16).padStart(8, "0"), text }));
}

function paragraphText(xml: string): string {
  return sliceParagraphs(xml)
    .map((paragraph) => extractParagraphPlainText(paragraph.xml).accepted)
    .join("\n");
}
