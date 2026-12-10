import { describe, expect, it } from "vitest";
import { parsePdfBytes } from "../src/parsers/pdf-parser.js";

describe("pdf columns", () => {
  it("reads stacked columns down each column before the next column", async () => {
    const ast = await parsePdfBytes(stackedColumns());
    const text = ast.clauses.map((clause) => clause.text).join("\n");
    expect(text.indexOf("Alpha clause one.")).toBeLessThan(text.indexOf("Beta clause one."));
    expect(text.replace(/\n/g, " ")).toContain("Alpha clause one. Alpha clause two.");
    expect(text.replace(/\n/g, " ")).toContain("Beta clause one. Beta clause two.");
  });

  it("keeps a rotated text run", async () => {
    const ast = await parsePdfBytes(rotated("ROTATEDFEE"));
    expect(ast.clauses.map((clause) => clause.text).join(" ")).toContain("ROTATEDFEE");
  });
});

function stackedColumns(): Uint8Array {
  const stream = [
    "BT /F1 12 Tf",
    "72 720 Td (Alpha clause one.) Tj",
    "0 -16 Td (Alpha clause two.) Tj",
    "260 16 Td (Beta clause one.) Tj",
    "0 -16 Td (Beta clause two.) Tj",
    "ET",
  ].join(" ");
  return pdf(stream);
}

function rotated(text: string): Uint8Array {
  return pdf(`BT /F1 12 Tf 0 1 -1 0 200 200 Tm (${text}) Tj ET`);
}

function pdf(stream: string): Uint8Array {
  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >> endobj\n",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) body += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(body);
}
