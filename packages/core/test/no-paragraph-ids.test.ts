import { describe, expect, it } from "vitest";
import { buildDocx, DocxFile, mergeDocuments, parseDocxBuffer, semanticDiff, traceClauses } from "mergeclause-core";

// Writers like python-docx omit Word's optional w14:paraId attribute.
async function doc(texts: string[], duplicateIds = false) {
  const paragraphs = texts.map((text) => ({ paraId: "00000001", text }));
  const file = await DocxFile.fromBuffer(await buildDocx({ paragraphs }));
  if (!duplicateIds) {
    const xml = (await file.text("word/document.xml"))!;
    file.setText("word/document.xml", xml.replace(/ w14:(paraId|textId)="[^"]+"/g, ""));
  }
  return parseDocxBuffer(await file.toBuffer());
}

describe("documents without unique paragraph IDs", () => {
  it("matches the original paragraphs after a heading is added", async () => {
    const texts = ["The provider shall be paid.", "Fees are due on Friday."];
    const left = await doc(texts);
    const right = await doc(["A new heading", ...texts]);
    const diff = semanticDiff(left.ast, right.ast, { leftLabel: "left", rightLabel: "right" });
    expect(diff.changes).toMatchObject([{ before: "", after: "A new heading", alignment: "right-only" }]);
  });

  it("keeps a conflict in a short clause and traces the base wording", async () => {
    const [base, left, right] = await Promise.all([12, 18, 6].map((months) => doc([`Liability is ${months} months.`])));
    const result = await mergeDocuments({ base, left, right });
    expect(result.conflicts).toHaveLength(1);
    const out = await parseDocxBuffer(result.docx);
    expect(out.ast.clauses.map((clause) => clause.text)).toEqual(["Liability is 12 months."]);
    const sources = [base.ast.clauses, left.ast.clauses, right.ast.clauses] as const;
    expect(traceClauses(...sources, out.ast.clauses)).toEqual([]);
    const unknown = await doc(["Liability is 42 months."]);
    expect(traceClauses(...sources, unknown.ast.clauses)).toHaveLength(1);
  });

  it.each([false, true])("anchors a conflict only on its clause (duplicate IDs: %s)", async (duplicateIds) => {
    const draft = (months: number) =>
      doc(["Payment terms.", `2. Liability. The total liability of Provider shall not exceed fees paid in the prior ${months} months.`], duplicateIds);
    const [base, left, right] = await Promise.all([draft(12), draft(18), draft(6)]);
    const result = await mergeDocuments({ base, left, right });
    expect(result.conflicts).toHaveLength(1);
    const out = await parseDocxBuffer(result.docx);
    const [heading, liability] = out.ast.clauses;
    expect(heading?.rawXml).not.toContain("w:comment");
    expect(liability?.text).toBe(base.ast.clauses[1]?.text);
    const id = result.conflicts[0]!.commentId;
    expect(out.ast.comments).toMatchObject([{ id, author: "mergeclause" }]);
    for (const tag of ["commentRangeStart", "commentRangeEnd", "commentReference"]) {
      expect(liability?.rawXml).toContain(`<w:${tag} w:id="${id}"`);
    }
  });
});
