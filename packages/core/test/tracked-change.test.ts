import { describe, expect, it } from "vitest";
import { diffText } from "../src/diff/token-diff.js";
import { rewriteParagraphText } from "../src/merge/run-edit.js";

const taxesBefore =
  "is responsible for all duties, taxes, and levies that apply to Fees, including sales, use, VAT, GST, or withholding, that ";
const taxesAfter =
  "is responsible for all duties, taxes, levies, and similar charges that apply to Fees, including sales, use, VAT, GST, or withholding, that ";

describe("word-boundary tracked changes", () => {
  it("keeps the taxes edit on whole words", () => {
    const hunks = diffText(taxesBefore, taxesAfter);
    expect(hunks.filter((hunk) => hunk.op === "delete").map((hunk) => hunk.text)).toEqual(["and levies"]);
    expect(hunks.filter((hunk) => hunk.op === "insert").map((hunk) => hunk.text)).toEqual(["levies, and similar charges"]);
    expect(hunks.some((hunk) => hunk.op === "equal" && hunk.text.includes("taxes, "))).toBe(true);
    const xml = rewriteParagraphText(
      `<w:p w:rsidR="00AA1111"><w:r w:rsidR="00BB2222"><w:rPr><w:sz w:val="16"/></w:rPr><w:t xml:space="preserve">${taxesBefore}</w:t></w:r></w:p>`,
      taxesAfter,
      "Tax Counsel",
      "2026-01-15T00:00:00Z",
    );
    expect(xml).toContain('w:rsidR="00AA1111"');
    expect(xml).toContain('w:rsidR="00BB2222"');
    expect(xml).toContain(">and levies</w:delText>");
    expect(xml).toContain(">levies, and similar charges</w:t>");
    expect(xml).not.toContain(">levi</w:t>");
    expect(xml).not.toContain(">charg</w:t>");
  });

  it("still inserts a suffix at the end of a word", () => {
    const hunks = diffText("Hello world today", "Hello worlds today");
    expect(hunks).toEqual([
      { op: "equal", text: "Hello world" },
      { op: "insert", text: "s" },
      { op: "equal", text: " today" },
    ]);
  });

  it("diffs Han text one character at a time", () => {
    const hunks = diffText("供应商应当在三十日内交付完整的系统。", "供应商应当在十五日内交付完整的系统。");
    const deleted = hunks.filter((hunk) => hunk.op === "delete").map((hunk) => hunk.text).join("");
    expect(deleted.length).toBeLessThan(8);
    expect(deleted).toContain("三");
    expect(hunks.some((hunk) => hunk.op === "equal" && hunk.text.includes("供应商"))).toBe(true);
    expect(hunks.some((hunk) => hunk.op === "equal" && hunk.text.includes("交付"))).toBe(true);
  });
});
