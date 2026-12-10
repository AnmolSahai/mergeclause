import { describe, expect, it } from "vitest";
import { buildPdf } from "../../../torture-tests/pdf.ts";
import { parsePdfBytes } from "../src/parsers/pdf-parser.js";

describe("pdf clause segmentation", () => {
  it("splits numbered clauses that share one line leading and joins a wrapped line", async () => {
    const pdf = buildPdf([
      [
        { x: 72, y: 700, text: "1. Services. Provider shall provide implementation services." },
        { x: 72, y: 686, text: "2. Fees. The official fees are payable monthly and continue on the" },
        { x: 72, y: 672, text: "next invoice." },
        { x: 72, y: 658, text: "3. Liability. The cap is twelve months." },
      ],
    ]);
    const ast = await parsePdfBytes(new Uint8Array(pdf));
    expect(ast.clauses.map((clause) => clause.text)).toEqual([
      "1. Services. Provider shall provide implementation services.",
      "2. Fees. The official fees are payable monthly and continue on the next invoice.",
      "3. Liability. The cap is twelve months.",
    ]);
  });

  it("keeps a compound hyphen that LibreOffice breaks at the line end", async () => {
    const pdf = buildPdf([
      [
        { x: 72, y: 700, text: "Either party may give notice of non-" },
        { x: 72, y: 686, text: "renewal before the period ends." },
      ],
    ]);
    const text = (await parsePdfBytes(new Uint8Array(pdf))).clauses.map((clause) => clause.text).join("\n");
    expect(text).toContain("non-renewal");
    expect(text).not.toContain("non- renewal");
    expect(text).not.toContain("nonrenewal");
  });
});
