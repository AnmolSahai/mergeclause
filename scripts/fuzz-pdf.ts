import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { parsePdfBytes } from "../packages/core/src/parsers/pdf-parser.ts";

const OUT = join(process.cwd(), "stress-out/pdf");

interface Case {
  name: string;
  bytes: Uint8Array;
  expectIncludes?: string[];
  expectEmpty?: boolean;
  note: string;
}

async function main(): Promise<void> {
  await mkdir(OUT, { recursive: true });
  const cases: Case[] = [
    { name: "helvetica", bytes: textPdf("Helvetica", "The vendor shall deliver the report."), expectIncludes: ["vendor shall deliver"], note: "WinAnsi Helvetica" },
    { name: "times", bytes: textPdf("Times-Roman", "Notices go to counsel within thirty days."), expectIncludes: ["Notices go to counsel"], note: "Times-Roman" },
    { name: "courier", bytes: textPdf("Courier", "Liability shall not exceed twelve months."), expectIncludes: ["twelve months"], note: "Courier" },
    {
      name: "two-column",
      bytes: columnPdf(),
      expectIncludes: ["LEFTALPHA one", "RIGHTBETA two"],
      note: "Two columns on one baseline. Left column is read before the right column.",
    },
    {
      name: "two-column-stacked",
      bytes: stackedColumnPdf(),
      expectIncludes: ["Alpha clause one. Alpha clause two. Beta clause one. Beta clause two."],
      note: "Two stacked columns. Column-major order keeps each column together.",
    },
    { name: "rotated", bytes: rotatedPdf(), expectIncludes: ["ROTATEDFEE"], note: "Text drawn with a 90 degree text matrix" },
    { name: "scanned", bytes: imageOnlyPdf(), expectEmpty: true, note: "Image-only page with no text operators" },
    { name: "ligature-winansi", bytes: textPdf("Helvetica", "The office filed the affidavit."), expectIncludes: ["office", "affidavit"], note: "Plain WinAnsi words" },
  ];
  const publicPdf = await fetchPublic();
  if (publicPdf) cases.push(publicPdf);
  const log: unknown[] = [];
  let wrong = 0;
  let silentEmpty = 0;
  for (const item of cases) {
    let extracted = "";
    let error = "";
    try {
      const ast = await parsePdfBytes(item.bytes);
      extracted = ast.clauses.map((clause) => clause.text).join("\n");
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    const missing = (item.expectIncludes ?? []).filter((needle) => !extracted.replace(/\n/g, " ").includes(needle));
    const orderBroken =
      item.name.startsWith("two-column") &&
      extracted.indexOf("LEFT") >= 0 &&
      extracted.indexOf("RIGHT") >= 0 &&
      extracted.indexOf("LEFT") > extracted.indexOf("RIGHT");
    const silent = !error && extracted.trim().length === 0;
    if (silent) silentEmpty += 1;
    if (missing.length > 0 || orderBroken || (item.expectEmpty === true && extracted.trim().length > 0) || (item.expectEmpty !== true && silent)) wrong += 1;
    const row = {
      name: item.name,
      note: item.note,
      chars: extracted.length,
      extracted: extracted.slice(0, 400),
      missing,
      silentEmpty: silent,
      error,
    };
    log.push(row);
    console.log(`${item.name}\tchars=${extracted.length}\tmissing=${missing.join(",") || "-"}${silent ? "\tSILENT_EMPTY" : ""}`);
  }
  const report = { cases: log.length, wrong, silentEmpty, log };
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ cases: report.cases, wrong, silentEmpty }));
}

async function fetchPublic(): Promise<Case | undefined> {
  const url = "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf";
  try {
    const response = await fetch(url);
    if (!response.ok) return undefined;
    const bytes = new Uint8Array(await response.arrayBuffer());
    let pdftotext = "";
    try {
      const path = join(OUT, "dummy.pdf");
      await writeFile(path, bytes);
      pdftotext = execFileSync("pdftotext", [path, "-"], { encoding: "utf8" });
    } catch {
      pdftotext = "";
    }
    return {
      name: "public-dummy",
      bytes,
      expectIncludes: pdftotext.trim().length > 0 ? [pdftotext.trim().slice(0, 12)] : [],
      note: `Public sample ${url}. pdftotext chars ${pdftotext.trim().length}.`,
    };
  } catch {
    return undefined;
  }
}

function textPdf(font: string, text: string): Uint8Array {
  const stream = `BT /F1 12 Tf 72 720 Td (${escapePdf(text)}) Tj ET`;
  return pdfDocument(font, stream, 1);
}

function columnPdf(): Uint8Array {
  const stream = "BT /F1 12 Tf 72 720 Td (LEFTALPHA one) Tj 280 0 Td (RIGHTBETA two) Tj ET";
  return pdfDocument("Helvetica", stream, 1);
}

function stackedColumnPdf(): Uint8Array {
  const stream = [
    "BT /F1 12 Tf",
    "72 720 Td (Alpha clause one.) Tj",
    "0 -16 Td (Alpha clause two.) Tj",
    "260 16 Td (Beta clause one.) Tj",
    "0 -16 Td (Beta clause two.) Tj",
    "ET",
  ].join(" ");
  return pdfDocument("Helvetica", stream, 1);
}

function rotatedPdf(): Uint8Array {
  const stream = "BT /F1 12 Tf 0 1 -1 0 200 200 Tm (ROTATEDFEE) Tj ET";
  return pdfDocument("Helvetica", stream, 1);
}

function imageOnlyPdf(): Uint8Array {
  const stream = "0 0 0 rg 72 72 100 100 re f";
  return pdfDocument("Helvetica", stream, 1);
}

function pdfDocument(font: string, stream: string, pages: number): Uint8Array {
  const objects: string[] = [];
  objects.push("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n");
  const kids = Array.from({ length: pages }, (_, index) => `${3 + index * 2} 0 R`).join(" ");
  objects.push(`2 0 obj << /Type /Pages /Count ${pages} /Kids [${kids}] >> endobj\n`);
  for (let page = 0; page < pages; page += 1) {
    const pageId = 3 + page * 2;
    const contentId = pageId + 1;
    objects.push(
      `${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${3 + pages * 2} 0 R >> >> /Contents ${contentId} 0 R >> endobj\n`,
    );
    objects.push(`${contentId} 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj\n`);
  }
  const fontId = 3 + pages * 2;
  objects.push(`${fontId} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /${font} >> endobj\n`);
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (let index = 1; index < offsets.length; index += 1) body += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(body);
}

function escapePdf(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

void main();
