import { deflateRawSync } from "node:zlib";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { diffText } from "../src/diff/token-diff.js";
import { MergeclauseError } from "../src/errors.js";
import { mergeDocuments } from "../src/merge/three-way.js";
import { traceClauses, transformXml } from "../src/merge/revisions.js";
import { buildDocx, type DocxParagraphInput } from "../src/ooxml/build-docx.js";
import { PACKAGE_LIMITS } from "../src/ooxml/limits.js";
import { extractParagraphPlainText, sliceParagraphs } from "../src/ooxml/paragraphs.js";
import { decodeXml } from "../src/ooxml/xml.js";
import { parseDocxBuffer } from "../src/parsers/docx-parser.js";
import { parseFragment } from "../src/ooxml/xml-tree.js";

const DATE = "2026-01-15T00:00:00Z";

function paras(entries: Array<[string, string]>): DocxParagraphInput[] {
  return entries.map(([paraId, text]) => ({ paraId, text }));
}

async function parsed(entries: Array<[string, string]>) {
  return parseDocxBuffer(await buildDocx({ paragraphs: paras(entries) }));
}

function accepted(xml: string): string {
  return sliceParagraphs(transformXml(xml, "accept"))
    .map((paragraph) => extractParagraphPlainText(paragraph.xml).accepted)
    .join("\n");
}

async function mergedText(base: Array<[string, string]>, left: Array<[string, string]>, right: Array<[string, string]>) {
  const result = await mergeDocuments({
    base: await parsed(base),
    left: await parsed(left),
    right: await parsed(right),
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    date: DATE,
  });
  const xml = (await (await parseDocxBuffer(result.docx)).file.text("word/document.xml")) ?? "";
  return { result, text: accepted(xml) };
}

describe("duplicate paragraph ids", () => {
  it("traces each copy instead of blaming the first paragraph with that id", async () => {
    const base: Array<[string, string]> = [
      ["00000064", "First clause stays."],
      ["00000064", "Second clause stays."],
      ["00000001", "Title."],
    ];
    const left: Array<[string, string]> = [
      ["00000064", "First clause stays."],
      ["00000064", "Second clause stays."],
      ["00000001", "Title changed."],
    ];
    const [baseDoc, leftDoc, rightDoc] = await Promise.all([parsed(base), parsed(left), parsed(base)]);
    const merged = await mergeDocuments({
      base: baseDoc,
      left: leftDoc,
      right: rightDoc,
      leftAuthor: "Left Counsel",
      rightAuthor: "Right Counsel",
      date: DATE,
    });
    const out = await parseDocxBuffer(merged.docx);
    expect(traceClauses(baseDoc.ast.clauses, leftDoc.ast.clauses, rightDoc.ast.clauses, out.ast.clauses)).toEqual([]);
    expect(accepted((await out.file.text("word/document.xml")) ?? "")).toContain("Title changed.");
    expect(accepted((await out.file.text("word/document.xml")) ?? "")).toContain("Second clause stays.");
  });
});

describe("namespace repair", () => {
  it("declares w14 when an inserted paragraph lands in a document that lacked it", async () => {
    const bare = await packageWith(
      contentTypes(),
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Alpha stays.</w:t></w:r></w:p></w:body></w:document>`,
    );
    const base = await parseDocxBuffer(bare);
    const left = await parsed([
      ["00000001", "Alpha stays."],
      ["0000000A", "A new clause."],
    ]);
    const merged = await mergeDocuments({
      base,
      left,
      right: base,
      leftAuthor: "Left Counsel",
      rightAuthor: "Right Counsel",
      date: DATE,
    });
    const xml = (await (await parseDocxBuffer(merged.docx)).file.text("word/document.xml")) ?? "";
    expect(xml).toContain('xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"');
    expect(xml).toContain("A new clause.");
  });
});

describe("numbered clause text", () => {
  it("keeps a one-sided change to the clause number", async () => {
    const base: Array<[string, string]> = [
      ["00000001", "2. The term is one year."],
      ["00000002", "Fees stay the same."],
    ];
    const left: Array<[string, string]> = [
      ["00000001", "9. The term is one year."],
      ["00000002", "Fees stay the same."],
    ];
    const merged = await mergedText(base, left, base);
    expect(merged.text).toBe("9. The term is one year.\nFees stay the same.");
    expect(merged.result.conflicts).toEqual([]);
  });

  it("keeps a section-number edit when the other side edits a later sentence", async () => {
    const base: Array<[string, string]> = [["00000011", "1.1 The vendor shall deliver. Fees are fixed."]];
    const left: Array<[string, string]> = [["00000011", "1.4 The vendor shall deliver. Fees are fixed."]];
    const right: Array<[string, string]> = [["00000011", "1.1 The vendor shall deliver. Fees are capped."]];
    const merged = await mergedText(base, left, right);
    expect(merged.text).toBe("1.4 The vendor shall deliver. Fees are capped.");
  });
});

describe("symmetric inserts", () => {
  it("accepts the same text and the same conflict set when the sides are swapped", async () => {
    const base: Array<[string, string]> = [
      ["00000001", "Alpha stays."],
      ["00000002", "Beta stays."],
    ];
    const left: Array<[string, string]> = [
      ["00000001", "Alpha stays."],
      ["0000000A", "Left added a new indemnity."],
      ["00000002", "Beta stays."],
    ];
    const right: Array<[string, string]> = [
      ["00000001", "Alpha stays."],
      ["0000000B", "Right added a new notice clause."],
      ["00000002", "Beta stays."],
    ];
    const forward = await mergedText(base, left, right);
    const backward = await mergedText(base, right, left);
    expect(backward.text).toBe(forward.text);
    expect(forward.text).toBe("Alpha stays.\nLeft added a new indemnity.\nRight added a new notice clause.\nBeta stays.");
    const key = (conflict: { leftText: string; rightText: string }) => [conflict.leftText, conflict.rightText].sort().join("|");
    expect(backward.result.conflicts.map(key).sort()).toEqual(forward.result.conflicts.map(key).sort());
  });

  it("does not invent a placeholder when both sides add different clauses", async () => {
    const base: Array<[string, string]> = [["00000001", "Alpha stays."]];
    const left: Array<[string, string]> = [
      ["00000001", "Alpha stays."],
      ["0000000A", "The vendor shall deliver the report within thirty days."],
    ];
    const right: Array<[string, string]> = [
      ["00000001", "Alpha stays."],
      ["0000000B", "The vendor shall deliver the report within fifteen days."],
    ];
    const [baseDoc, leftDoc, rightDoc] = await Promise.all([parsed(base), parsed(left), parsed(right)]);
    const result = await mergeDocuments({
      base: baseDoc,
      left: leftDoc,
      right: rightDoc,
      leftAuthor: "Left Counsel",
      rightAuthor: "Right Counsel",
      date: DATE,
    });
    const out = await parseDocxBuffer(result.docx);
    const xml = (await out.file.text("word/document.xml")) ?? "";
    expect(accepted(xml)).toBe("Alpha stays.");
    expect(result.conflicts).toHaveLength(1);
    expect(traceClauses(baseDoc.ast.clauses, leftDoc.ast.clauses, rightDoc.ast.clauses, out.ast.clauses)).toEqual([]);
    expect(out.ast.comments.some((comment) => comment.text.includes("thirty days") && comment.text.includes("fifteen days"))).toBe(true);
  });

  it("keeps insert order when both sides added the same new clauses", async () => {
    const base: Array<[string, string]> = [["00000001", "Alpha stays."]];
    const edited: Array<[string, string]> = [
      ["00000001", "Alpha stays."],
      ["0000000A", "Zebra comes first in this draft."],
      ["0000000B", "Aardvark was inserted second."],
    ];
    const merged = await mergedText(base, edited, edited);
    expect(merged.text).toBe("Alpha stays.\nZebra comes first in this draft.\nAardvark was inserted second.");
    expect(merged.result.conflicts).toEqual([]);
  });

  it("keeps one side's insert order when the other side adds nothing", async () => {
    const base: Array<[string, string]> = [["00000001", "Alpha stays."]];
    const left: Array<[string, string]> = [
      ["00000001", "Alpha stays."],
      ["0000000A", "Zebra comes first in this draft."],
      ["0000000B", "Aardvark was inserted second."],
    ];
    const merged = await mergedText(base, left, base);
    expect(merged.text).toBe("Alpha stays.\nZebra comes first in this draft.\nAardvark was inserted second.");
  });
});

describe("metamorphic merge", () => {
  it("treats identical sides as one redline and a one-sided edit as that redline", async () => {
    const base: Array<[string, string]> = [
      ["00000001", "The fee is fifty percent."],
      ["00000002", "The term is one year."],
    ];
    const edited: Array<[string, string]> = [
      ["00000001", "The fee is ten percent."],
      ["00000002", "The term is two years."],
    ];
    const both = await mergedText(base, edited, edited);
    const rightOnly = await mergedText(base, base, edited);
    expect(both.text).toBe("The fee is ten percent.\nThe term is two years.");
    expect(rightOnly.text).toBe(both.text);
  });

  it("composes per-author accept and treats a second reject as a no-op", async () => {
    const base: Array<[string, string]> = [["00000001", "The fee is fifty percent. The term is one year."]];
    const left: Array<[string, string]> = [["00000001", "The fee is ten percent. The term is one year."]];
    const right: Array<[string, string]> = [["00000001", "The fee is fifty percent. The term is two years."]];
    const merged = await mergedText(base, left, right);
    const xml = (await (await parseDocxBuffer(merged.result.docx)).file.text("word/document.xml")) ?? "";
    const staged = transformXml(transformXml(xml, "accept", "Left Counsel"), "accept", "Right Counsel");
    expect(accepted(staged)).toBe(accepted(transformXml(xml, "accept")));
    const once = transformXml(xml, "reject");
    expect(transformXml(once, "reject")).toBe(once);
  });

  it("stays stable when a merge result is merged with itself", async () => {
    const base: Array<[string, string]> = [["00000001", "The fee is fifty percent."]];
    const left: Array<[string, string]> = [["00000001", "The fee is ten percent."]];
    const right: Array<[string, string]> = [["00000021", "Notices go by email."], ["00000001", "The fee is fifty percent."]];
    const merged = await mergedText(base, left, right);
    const parsed = await parseDocxBuffer(merged.result.docx);
    const again = await mergeDocuments({
      base: parsed,
      left: parsed,
      right: parsed,
      leftAuthor: "Left Counsel",
      rightAuthor: "Right Counsel",
      date: DATE,
    });
    const xml = (await (await parseDocxBuffer(again.docx)).file.text("word/document.xml")) ?? "";
    expect(accepted(xml)).toBe(merged.text);
    expect(again.conflicts).toEqual([]);
  });
});

describe("hostile docx input", () => {
  it("rejects an out-of-range character reference as invalid XML", () => {
    expect(() => decodeXml("&#1114112;")).toThrow(MergeclauseError);
    expect(() => decodeXml("&#xD800;")).toThrow(MergeclauseError);
    expect(decodeXml("Tom &amp; Jerry")).toBe("Tom & Jerry");
  });

  it("rejects nested XML before the call stack overflows", () => {
    const nested = `${"<w:sdt>".repeat(PACKAGE_LIMITS.maxXmlDepth + 5)}<w:t>x</w:t>${"</w:sdt>".repeat(PACKAGE_LIMITS.maxXmlDepth + 5)}`;
    expect(() => parseFragment(nested)).toThrow(MergeclauseError);
  });

  it("rejects a non-docx, a legacy .doc, and a renamed PDF", async () => {
    await expect(parseDocxBuffer(Uint8Array.from([1, 2, 3, 4]))).rejects.toBeInstanceOf(MergeclauseError);
    await expect(parseDocxBuffer(Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]))).rejects.toThrow(
      /password-protected or legacy/,
    );
    await expect(parseDocxBuffer(new TextEncoder().encode("%PDF-1.7\n"))).rejects.toThrow(/PDF/);
  });

  it("rejects a zip bomb from the central directory before inflating it", async () => {
    const payload = Buffer.alloc(2 * 1024 * 1024, 0);
    const compressed = deflateRawSync(payload);
    expect(payload.length / compressed.length).toBeGreaterThan(PACKAGE_LIMITS.maxCompressionRatio);
    const zip = await zipWith({
      "[Content_Types].xml": contentTypes(),
      "word/document.xml": compressed,
    }, { "word/document.xml": { compressed: true, uncompressedSize: payload.length } });
    const started = Date.now();
    await expect(parseDocxBuffer(zip)).rejects.toThrow(/expands too far/);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("rejects too many entries, path traversal, encryption, macros, and templates", async () => {
    const many = new JSZip();
    for (let index = 0; index < PACKAGE_LIMITS.maxZipEntries + 1; index += 1) many.file(`word/extra-${index}.xml`, "<x/>");
    many.file("[Content_Types].xml", contentTypes());
    many.file("word/document.xml", documentXml("Hi."));
    await expect(parseDocxBuffer(await many.generateAsync({ type: "uint8array" }))).rejects.toThrow(/entries/);

    const escape = new JSZip();
    escape.file("[Content_Types].xml", contentTypes());
    escape.file("word/document.xml", documentXml("Hi."));
    escape.file("../outside.txt", "nope");
    await expect(parseDocxBuffer(await escape.generateAsync({ type: "uint8array" }))).rejects.toThrow(/escapes the package/);

    const encrypted = new JSZip();
    encrypted.file("EncryptionInfo", "x");
    encrypted.file("EncryptedPackage", "y");
    await expect(parseDocxBuffer(await encrypted.generateAsync({ type: "uint8array" }))).rejects.toThrow(/password-protected/);

    const macros = await packageWith(contentTypes("application/vnd.ms-word.document.macroEnabled.main+xml"), documentXml("Hi."));
    await expect(parseDocxBuffer(macros)).rejects.toThrow(/macro-enabled/);

    const template = await packageWith(
      contentTypes("application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml"),
      documentXml("Hi."),
    );
    await expect(parseDocxBuffer(template)).rejects.toThrow(/template/);
  });

  it("rejects a DTD, malformed XML, a huge run, and thousands of page breaks", async () => {
    const dtd = `<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="0">&lol2;</w:comment></w:comments>`;
    const zip = new JSZip();
    zip.file("[Content_Types].xml", contentTypes());
    zip.file("word/document.xml", documentXml("Hi."));
    zip.file("word/comments.xml", dtd);
    const started = Date.now();
    await expect(parseDocxBuffer(await zip.generateAsync({ type: "uint8array" }))).rejects.toThrow(/DTD or entity/);
    expect(Date.now() - started).toBeLessThan(2_000);

    const broken = new JSZip();
    broken.file("[Content_Types].xml", contentTypes());
    broken.file("word/document.xml", "<w:document><w:p></w:nope>");
    await expect(parseDocxBuffer(await broken.generateAsync({ type: "uint8array" }))).rejects.toBeInstanceOf(MergeclauseError);

    let seed = 0x12345678;
    const chars = new Array<string>(PACKAGE_LIMITS.maxTextNodeChars + 32);
    for (let index = 0; index < chars.length; index += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      chars[index] = String.fromCharCode(65 + (seed % 26));
    }
    const huge = new JSZip();
    huge.file("[Content_Types].xml", contentTypes());
    huge.file("word/document.xml", documentXml(chars.join("")));
    await expect(parseDocxBuffer(await huge.generateAsync({ type: "uint8array" }))).rejects.toThrow(/text run/);

    const breaks = Array.from({ length: PACKAGE_LIMITS.maxPageBreaks + 1 }, () => `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`).join("");
    const pages = new JSZip();
    pages.file("[Content_Types].xml", contentTypes());
    pages.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${breaks}</w:body></w:document>`,
    );
    await expect(parseDocxBuffer(await pages.generateAsync({ type: "uint8array" }))).rejects.toThrow(/page breaks/);
  });

  it("diffs a token that would otherwise be encoded as a surrogate", () => {
    const count = 55_100;
    const tokens = Array.from({ length: count }, (_, index) => `t${index}`);
    const after = tokens.slice();
    after[55_050] = "changed";
    const hunks = diffText(tokens.join(" "), after.join(" "));
    const deleted = hunks.filter((hunk) => hunk.op === "delete").map((hunk) => hunk.text).join("");
    const inserted = hunks.filter((hunk) => hunk.op === "insert").map((hunk) => hunk.text).join("");
    expect(deleted).toBe("t55050");
    expect(inserted).toBe("changed");
  });

  it("refuses a token vocabulary that would not fit in one code unit", () => {
    const tokens = Array.from({ length: PACKAGE_LIMITS.maxUniqueTokens + 1 }, (_, index) => `w${index}`).join(" ");
    expect(() => diffText(tokens, `${tokens} extra`)).toThrow(MergeclauseError);
  });
});

function documentXml(text: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
}

function contentTypes(main = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${main}"/></Types>`;
}

async function packageWith(types: string, document: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", types);
  zip.file("word/document.xml", document);
  return zip.generateAsync({ type: "uint8array" });
}

async function zipWith(
  files: Record<string, Uint8Array | string>,
  overrides: Record<string, { compressed?: boolean; uncompressedSize: number }>,
): Promise<Uint8Array> {
  const parts = Object.entries(files).map(([name, body]) => {
    const raw = typeof body === "string" ? Buffer.from(body) : Buffer.from(body);
    const override = overrides[name];
    const compressed = override?.compressed ? raw : deflateRawSync(raw);
    const method = override?.compressed ? 8 : 8;
    return {
      name,
      method,
      compressed,
      uncompressedSize: override?.uncompressedSize ?? raw.length,
    };
  });
  return buildZip(parts);
}

function buildZip(parts: Array<{ name: string; method: number; compressed: Buffer; uncompressedSize: number }>): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = Buffer.from(part.name);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(part.method, 8);
    local.writeUInt32LE(part.compressed.length, 18);
    local.writeUInt32LE(part.uncompressedSize, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    locals.push(local, part.compressed);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(part.method, 10);
    central.writeUInt32LE(part.compressed.length, 20);
    central.writeUInt32LE(part.uncompressedSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + part.compressed.length;
  }
  const central = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(parts.length, 8);
  eocd.writeUInt16LE(parts.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Uint8Array.from(Buffer.concat([...locals, central, eocd]));
}
