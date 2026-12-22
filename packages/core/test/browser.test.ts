import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { buildPdf } from "../../../torture-tests/pdf.ts";
import * as browser from "../src/browser.js";
import { buildDocx, parseDocxBuffer, parsePdfBytes, semanticDiff } from "../src/index.js";

describe("in-memory browser comparisons", () => {
  it("produces the same clauses and comparison as the Node entry without closing the caller's PDF", async () => {
    const data = await buildDocx({
      paragraphs: [{ paraId: "00000001", text: "3. Liability. The total liability shall not exceed the fees paid in the last twelve months." }],
    });
    const pdf = buildPdf([[{ x: 72, y: 680, text: "3. Liability. The total liability shall exceed the fees paid in the last twelve months." }]]);
    const original = await browser.parseDocxBuffer(data);
    const doc = await getDocument({ data: new Uint8Array(pdf), isEvalSupported: false, verbosity: 0 }).promise;
    try {
      const revised = await browser.parsePdfDocument(doc);
      const expectedOriginal = (await parseDocxBuffer(data)).ast;
      const expectedRevised = await parsePdfBytes(new Uint8Array(pdf));
      expect(original.ast).toEqual(expectedOriginal);
      expect(revised).toEqual(expectedRevised);
      const labels = { leftLabel: "draft.docx", rightLabel: "returned.pdf" };
      const diff = browser.semanticDiff(original.ast, revised, labels);
      expect(diff).toEqual(semanticDiff(expectedOriginal, expectedRevised, labels));
      expect(browser.formatSemanticDiff(diff)).toContain("NEGATION_FLIP");
      const change = diff.changes[0]!;
      expect(browser.diffText(change.before, change.after)).toContainEqual({ op: "delete", text: "not " });
      expect(await doc.getPage(1)).toBeDefined();
    } finally {
      await doc.destroy();
    }
  });

  it("enforces the existing file and page limits", async () => {
    await expect(browser.parseDocxBuffer(new Uint8Array())).rejects.toThrow("docx is empty");
    const oversized = {
      numPages: browser.PACKAGE_LIMITS.maxPdfPages + 1,
      getPage: async () => { throw new Error("should not read a page"); },
    };
    await expect(browser.parsePdfDocument(oversized)).rejects.toThrow(/pages; limit/);
  });
});
