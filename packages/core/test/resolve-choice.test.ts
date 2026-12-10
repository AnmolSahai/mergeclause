import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { adversarialCases } from "../../../torture-tests/adversarial.ts";
import { generateAll } from "../../../torture-tests/generate.ts";
import type { ResolutionChoice } from "../src/ast/schema.js";
import { buildDocx, type DocxParagraphInput } from "../src/ooxml/build-docx.js";
import { extractParagraphPlainText } from "../src/ooxml/paragraphs.js";
import { mergeDocuments } from "../src/merge/three-way.js";
import { rewriteParagraphText } from "../src/merge/run-edit.js";
import { parseDocx, parseDocxBuffer, type ParsedDocx } from "../src/parsers/docx-parser.js";

const DATE = "2026-01-15T00:00:00Z";
const CHOICES = ["left", "right", "base"] as const;

describe("resolve conflict", () => {
  it("does not count a tab stop as paragraph text, so a rewrite can land", () => {
    const xml = `<w:p w14:paraId="00000001"><w:pPr><w:tabs><w:tab w:val="left" w:pos="519"/></w:tabs></w:pPr><w:r><w:t xml:space="preserve">Hello </w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>world</w:t></w:r></w:p>`;
    expect(extractParagraphPlainText(xml).accepted).toBe("Hello \tworld");
    const rewritten = rewriteParagraphText(xml, "Hello \tthere", "Tax Counsel", DATE);
    expect(extractParagraphPlainText(rewritten).accepted).toBe("Hello \tthere");
    expect(rewritten).toContain('w:author="Tax Counsel"');
  });

  it("applies left, right, and base on the Common Paper pilot conflict", async () => {
    const dir = join(process.cwd(), "torture-tests/09-real-world-msa");
    const base = await parseDocx(join(dir, "base.docx"));
    const left = await parseDocx(join(dir, "left.docx"));
    const right = await parseDocx(join(dir, "right.docx"));
    const input = { base, left, right, leftAuthor: "Tax Counsel", rightAuthor: "Privacy Counsel", date: DATE };
    const merged = await mergeDocuments(input);
    expect(merged.conflicts).toHaveLength(1);
    const conflict = merged.conflicts[0];
    expect(conflict?.paraId).toBeTruthy();
    const paraId = conflict?.paraId ?? "";
    const resolved = await Promise.all(CHOICES.map((choice) => mergeDocuments({ ...input, resolutions: { "1": choice } })));
    expect(Buffer.from(resolved[0]?.docx ?? new Uint8Array()).equals(Buffer.from(resolved[1]?.docx ?? new Uint8Array()))).toBe(false);
    for (const [index, choice] of CHOICES.entries()) {
      const result = resolved[index];
      expect(result?.conflicts).toEqual([]);
      const out = await parseDocxBuffer(result?.docx ?? new Uint8Array());
      expect(acceptedParagraph(out, paraId)).toBe(sideText(base, left, right, paraId, choice));
      if (choice === "base") continue;
      const xml = paragraphXml(out, paraId);
      expect(xml).toContain(`w:author="${choice === "left" ? "Tax Counsel" : "Privacy Counsel"}"`);
      expect(xml).toMatch(/<w:(?:ins|del)\b/);
      expect(acceptedParagraph(out, paraId)).toContain(choice === "left" ? "30 days" : "90 days");
    }
    await expect(mergeDocuments({ ...input, resolutions: { "99": "left" } })).rejects.toThrow(/unknown conflict id 99; valid ids: 1/);
  });

  it("resolves every corpus conflict to that side's accepted paragraph text", async () => {
    const root = await mkdtemp(join(tmpdir(), "mergeclause-resolve-"));
    await generateAll(root);
    const triples: Array<{ base: string; left: string; right: string }> = [
      { base: "04-comments-both-sides/base.docx", left: "04-comments-both-sides/left.docx", right: "04-comments-both-sides/right.docx" },
      { base: "05-nested-numbering/base.docx", left: "05-nested-numbering/left.docx", right: "05-nested-numbering/right.docx" },
      { base: "06-preexisting-tracked-change/base.docx", left: "06-preexisting-tracked-change/left.docx", right: "06-preexisting-tracked-change/right.docx" },
      { base: "07-overlap-conflict/base.docx", left: "07-overlap-conflict/left.docx", right: "07-overlap-conflict/right.docx" },
    ];
    let conflicts = 0;
    for (const triple of triples) {
      conflicts += await expectResolutions(
        await parseDocx(join(root, triple.base)),
        await parseDocx(join(root, triple.left)),
        await parseDocx(join(root, triple.right)),
        "Left Counsel",
        "Right Counsel",
      );
    }
    for (const item of await adversarialCases()) {
      conflicts += await expectResolutions(
        await parseDocxBuffer(item.base),
        await parseDocxBuffer(item.left),
        await parseDocxBuffer(item.right),
        item.leftAuthor,
        item.rightAuthor,
      );
    }
    expect(conflicts).toBeGreaterThan(0);
  });

  it("matches the chosen side for a generated overlapping edit", async () => {
    await fc.assert(
      fc.asyncProperty(docArb, editArb, editArb, async (baseTexts, leftEdits, rightEdits) => {
        const [base, left, right] = await Promise.all([
          parseDocxBuffer(await buildDocx({ paragraphs: paragraphs(baseTexts) })),
          parseDocxBuffer(await buildDocx({ paragraphs: paragraphs(applyEdits(baseTexts, leftEdits)) })),
          parseDocxBuffer(await buildDocx({ paragraphs: paragraphs(applyEdits(baseTexts, rightEdits)) })),
        ]);
        await expectResolutions(base, left, right, "Left Counsel", "Right Counsel");
      }),
      { seed: 20261215, numRuns: 20, endOnFailure: true },
    );
  });

  it("lists valid ids when the conflict id is unknown", async () => {
    const base = await parseDocxBuffer(await buildDocx({ paragraphs: paragraphs(["The fee is twelve percent."]) }));
    await expect(
      mergeDocuments({
        base,
        left: base,
        right: base,
        date: DATE,
        resolutions: { "4": "right" },
      }),
    ).rejects.toThrow(/unknown conflict id 4; valid ids: \(none\)/);
  });
});

async function expectResolutions(
  base: ParsedDocx,
  left: ParsedDocx,
  right: ParsedDocx,
  leftAuthor: string,
  rightAuthor: string,
): Promise<number> {
  const input = { base, left, right, leftAuthor, rightAuthor, date: DATE };
  const merged = await mergeDocuments(input);
  for (const conflict of merged.conflicts) {
    for (const choice of CHOICES) {
      const resolved = await mergeDocuments({ ...input, resolutions: { [conflict.id]: choice } });
      expect(resolved.conflicts.map((item) => item.id)).not.toContain(conflict.id);
      const out = await parseDocxBuffer(resolved.docx);
      if (conflict.paraId) {
        expect(acceptedParagraph(out, conflict.paraId)).toBe(sideText(base, left, right, conflict.paraId, choice));
        continue;
      }
      const texts = out.ast.clauses.map((clause) => clause.text);
      if (choice === "left") expect(texts).toContain(conflict.leftText);
      if (choice === "right") expect(texts).toContain(conflict.rightText);
    }
  }
  if (merged.conflicts.length > 0) {
    await expect(mergeDocuments({ ...input, resolutions: { "no-such-conflict": "base" } })).rejects.toThrow(/valid ids:/);
  }
  return merged.conflicts.length;
}

function sideText(base: ParsedDocx, left: ParsedDocx, right: ParsedDocx, paraId: string, choice: ResolutionChoice): string {
  const side = choice === "left" ? left : choice === "right" ? right : base;
  return acceptedParagraph(side, paraId) ?? "";
}

function acceptedParagraph(doc: ParsedDocx, paraId: string): string | undefined {
  const clause = doc.ast.clauses.find((item) => item.paraId === paraId);
  if (!clause?.rawXml) return undefined;
  return extractParagraphPlainText(clause.rawXml).accepted;
}

function paragraphXml(doc: ParsedDocx, paraId: string): string {
  const clause = doc.ast.clauses.find((item) => item.paraId === paraId);
  if (!clause?.rawXml) throw new Error(`missing paragraph ${paraId}`);
  return clause.rawXml;
}

const WORDS = ["alpha", "beta", "fee", "term", "party", "notice", "vendor", "report", "shall", "deliver", "thirty", "within", "days"];

const docArb = fc.array(
  fc.array(fc.constantFrom(...WORDS), { minLength: 4, maxLength: 8 }).map((words) => `${words.join(" ")}.`),
  { minLength: 2, maxLength: 4 },
);

const editArb = fc.array(
  fc.record({
    index: fc.integer({ min: 0, max: 3 }),
    kind: fc.constantFrom("replace", "delete", "insert"),
    word: fc.constantFrom(...WORDS),
  }),
  { maxLength: 2 },
);

function paragraphs(texts: readonly string[]): DocxParagraphInput[] {
  return texts.map((text, index) => ({ paraId: (index + 1).toString(16).padStart(8, "0").toUpperCase(), text }));
}

function applyEdits(texts: readonly string[], edits: readonly { index: number; kind: string; word: string }[]): string[] {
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
    next[index] = current.replace(/\.$/u, ` ${edit.word}.`);
  }
  return next;
}
