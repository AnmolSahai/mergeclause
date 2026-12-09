export interface PdfTextLine {
  x: number;
  y: number;
  /** ASCII plus U+FB01 (fi ligature) and U+00AD (soft hyphen). */
  text: string;
}

export function buildPdf(pages: PdfTextLine[][]): Uint8Array {
  const nPages = pages.length;
  const cmapId = 3;
  const fontId = 4;
  const pageStart = 5;
  const contentStart = pageStart + nPages;
  const total = contentStart + nPages - 1;
  const objects: string[] = new Array(total + 1);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  const kids = Array.from({ length: nPages }, (_, index) => `${pageStart + index} 0 R`).join(" ");
  objects[2] = `<< /Type /Pages /Count ${nPages} /Kids [${kids}] >>`;
  const cmap = cmapStream();
  objects[cmapId] = streamObject(cmap);
  objects[fontId] =
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [1 /fi] >> /ToUnicode ${cmapId} 0 R >>`;
  pages.forEach((lines, index) => {
    const contentId = contentStart + index;
    objects[pageStart + index] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    objects[contentId] = streamObject(pageOperators(lines));
  });

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id <= total; id += 1) {
    offsets[id] = Buffer.byteLength(out, "latin1");
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${total + 1}\n`;
  out += "0000000000 65535 f \n";
  for (let id = 1; id <= total; id += 1) {
    out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer << /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

function streamObject(data: string): string {
  const body = `${data}\n`;
  return `<< /Length ${Buffer.byteLength(body, "latin1")} >>\nstream\n${body}endstream`;
}

function pageOperators(lines: readonly PdfTextLine[]): string {
  return lines
    .map((line) => `BT\n/F1 11 Tf\n1 0 0 1 ${line.x} ${line.y} Tm\n(${encodePdfLiteral(line.text)}) Tj\nET`)
    .join("\n");
}

function encodePdfLiteral(text: string): string {
  let encoded = "";
  for (const char of text) {
    if (char === "\uFB01") encoded += "\\001";
    else if (char === "\u00AD") encoded += "\u00AD";
    else if (char === "\\" || char === "(" || char === ")") encoded += `\\${char}`;
    else if (char.charCodeAt(0) < 32 || char.charCodeAt(0) > 126) {
      throw new Error(`PDF text contains unsupported character U+${char.codePointAt(0)!.toString(16)}`);
    } else encoded += char;
  }
  return encoded;
}

function cmapStream(): string {
  const pairs: string[] = [];
  for (let code = 0x20; code <= 0x7e; code += 1) {
    pairs.push(`<${code.toString(16).padStart(2, "0").toUpperCase()}> <${code.toString(16).padStart(4, "0").toUpperCase()}>`);
  }
  pairs.push("<01> <FB01>");
  pairs.push("<AD> <00AD>");
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Mergeclause def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<00> <FF>",
    "endcodespacerange",
    `${pairs.length} beginbfchar`,
    ...pairs,
    "endbfchar",
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");
}
