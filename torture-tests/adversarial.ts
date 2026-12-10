import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildDocx, numPr, type DocxCommentInput, type DocxParagraphInput } from "../packages/core/src/ooxml/build-docx.ts";
import { DocxFile } from "../packages/core/src/ooxml/docx-file.ts";
import { escapeXml } from "../packages/core/src/ooxml/xml.ts";

export interface AdversarialCase {
  name: string;
  base: Uint8Array;
  left: Uint8Array;
  right: Uint8Array;
  leftAuthor: string;
  rightAuthor: string;
  expectAuthors: string[];
  expectTrackedChanges: boolean;
  expectComments?: boolean;
}

const DATE = "2026-01-15T00:00:00Z";
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

export async function adversarialCases(): Promise<AdversarialCase[]> {
  const authors = { leftAuthor: "Left Counsel", rightAuthor: "Right Counsel" };
  return [
    await textCase("10-sentence-overlap", authors, ["mergeclause"], false, true, {
      base: [p("000000A1", "The fee is two percent. The term is one year.")],
      left: [p("000000A1", "The fee is two hundred percent. The term is one year.")],
      right: [p("000000A1", "The fee is fifty percent. The term is one year.")],
    }),
    await textCase("11-sentence-split", authors, ["Left Counsel", "Right Counsel"], true, false, {
      base: [p("000000B1", "The fee is two percent. The term is one year.")],
      left: [p("000000B1", "The fee is fifty percent. The term is one year.")],
      right: [p("000000B1", "The fee is two percent. The term is two years.")],
    }),
    await textCase("12-preexisting-edit", authors, ["Original Author", "Left Counsel"], true, false, {
      base: [p("000000C1", feeInner(" per year."))],
      left: [p("000000C1", "The fee is $12,000 per month.")],
      right: [p("000000C1", feeInner(" per year."))],
    }),
    await textCase("13-nested-move", authors, ["Ann", "Bo", "Left Counsel"], true, false, {
      base: [p("000000D1", nestedMove(" tail"))],
      left: [p("000000D1", "kept text moved extra tail")],
      right: [p("000000D1", nestedMove(" tail"))],
    }),
    await textCase("14-move-insert", authors, ["Left Counsel"], true, false, {
      base: [p("000000E1", "Alpha stays."), p("000000E2", "Beta stays."), p("000000E3", "Gamma moves.")],
      left: [
        p("000000E3", "Gamma moves."),
        p("000000E1", "Alpha stays."),
        p("000000E2", "Beta stays."),
        p("000000E4", "Delta is new."),
      ],
      right: [p("000000E1", "Alpha stays."), p("000000E2", "Beta stays."), p("000000E3", "Gamma moves.")],
    }),
    await commentCase(),
    await textCase("16-numbered", authors, ["Left Counsel"], true, false, {
      base: [item("00000A61", "Alpha"), item("00000A62", "Beta"), item("00000A63", "Gamma")],
      left: [item("00000A62", "Beta"), item("00000A63", "Gamma")],
      right: [item("00000A61", "Alpha"), item("00000A62", "Beta"), item("00000A63", "Gamma")],
    }),
    await textCase("17-tabs", authors, ["Left Counsel"], true, false, {
      base: [p("00000B01", `<w:r><w:t xml:space="preserve">Hello</w:t><w:tab/><w:t xml:space="preserve">world</w:t><w:br/><w:t xml:space="preserve">next</w:t></w:r>`)],
      left: [p("00000B01", "Hello\tWORLD\nnext")],
      right: [p("00000B01", `<w:r><w:t xml:space="preserve">Hello</w:t><w:tab/><w:t xml:space="preserve">world</w:t><w:br/><w:t xml:space="preserve">next</w:t></w:r>`)],
    }),
    await fieldsCase(),
    await tableCase(),
    await textCase("20-paragraph-mark", authors, ["Left Counsel"], true, false, {
      base: [p("00000F01", "Keep this."), p("00000F02", t("Delete this paragraph."))],
      left: [p("00000F01", "Keep this.")],
      right: [p("00000F01", "Keep this."), p("00000F02", t("Delete this paragraph."))],
    }),
    await referencedPartsCase(authors),
    await textCase("21-cjk", authors, ["Left Counsel"], true, false, {
      base: [p("00001001", "供应商应当在三十日内交付完整的系统。")],
      left: [p("00001001", "供应商应当在十五日内交付完整的系统。")],
      right: [p("00001001", "供应商应当在三十日内交付完整的系统。")],
    }),
    await textCase("22-unsupported", authors, ["Left Counsel"], true, false, {
      base: [p("00001101", "Editable sentence."), p("00001102", mathInner("x"))],
      left: [p("00001101", "Editable sentence changed."), p("00001102", mathInner("y"))],
      right: [p("00001101", "Editable sentence."), p("00001102", mathInner("x"))],
    }),
  ];
}

export async function writeAdversarial(root: string): Promise<AdversarialCase[]> {
  const cases = await adversarialCases();
  for (const item of cases) {
    const dir = join(root, item.name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "base.docx"), item.base);
    await writeFile(join(dir, "left.docx"), item.left);
    await writeFile(join(dir, "right.docx"), item.right);
  }
  return cases;
}

async function textCase(
  name: string,
  authors: { leftAuthor: string; rightAuthor: string },
  expectAuthors: string[],
  expectTrackedChanges: boolean,
  expectComments: boolean,
  docs: { base: string[]; left: string[]; right: string[] },
): Promise<AdversarialCase> {
  return {
    name,
    base: await (await bodyDoc(docs.base.join(""))).toBuffer(),
    left: await (await bodyDoc(docs.left.join(""))).toBuffer(),
    right: await (await bodyDoc(docs.right.join(""))).toBuffer(),
    ...authors,
    expectAuthors,
    expectTrackedChanges,
    ...(expectComments ? { expectComments } : {}),
  };
}

async function commentCase(): Promise<AdversarialCase> {
  const comments: DocxCommentInput[] = Array.from({ length: 4 }, (_, index) => ({
    id: String(index),
    author: "Base Counsel",
    date: DATE,
    text: `Note ${index} on the clause.`,
    paraId: `0000C10${index}`,
  }));
  const paragraphs: DocxParagraphInput[] = comments.map((comment, index) => ({
    paraId: `000000F${index}`,
    text: `Clause ${index} stands.`,
    commentIds: [comment.id],
  }));
  const addedParagraphs = paragraphs.map((paragraph, index) =>
    index === 0 ? { ...paragraph, commentIds: [...(paragraph.commentIds ?? []), "8"] } : paragraph,
  );
  const base = await buildDocx({ paragraphs, comments, people: [{ author: "Base Counsel", providerId: "None", userId: "base" }] });
  const added = await buildDocx({
    paragraphs: addedParagraphs,
    comments: [...comments, { id: "8", author: "Left Counsel", date: DATE, text: "Same new note on fees.", paraId: "0000C180" }],
    people: [
      { author: "Base Counsel", providerId: "None", userId: "base" },
      { author: "Left Counsel", providerId: "None", userId: "left" },
    ],
  });
  return {
    name: "15-comment-dedupe",
    base,
    left: added,
    right: added,
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    expectAuthors: ["Base Counsel", "Left Counsel"],
    expectTrackedChanges: false,
    expectComments: true,
  };
}

async function fieldsCase(): Promise<AdversarialCase> {
  const field = [
    `<w:r><w:t xml:space="preserve">See </w:t></w:r>`,
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r>`,
    `<w:r><w:instrText xml:space="preserve"> REF bookmark </w:instrText></w:r>`,
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>`,
    `<w:ins w:id="4" w:author="Ann" w:date="2026-01-10T00:00:00Z" w16du:dateUtc="2026-01-10T00:00:00Z"><w:r><w:t>Section 1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:ins>`,
    `<w:r><w:t xml:space="preserve"> today.</w:t></w:r>`,
  ].join("");
  const image = `${t("Logo ")}<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="9525" cy="9525"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="1" name="pixel"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="pixel.png"/><pic:cNvPicPr><a:picLocks noChangeAspect="1"/></pic:cNvPicPr></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const sdt = `<w:sdt><w:sdtPr><w:alias w:val="Party"/><w:tag w:val="party"/><w:id w:val="9"/></w:sdtPr><w:sdtContent>${t("Customer")}</w:sdtContent></w:sdt>`;
  const custom = `<w:customXml w:element="clause"><w:customXmlPr><w:attr w:name="id" w:val="c1"/></w:customXmlPr>${t("Custom clause.")}</w:customXml>`;
  const baseBody = [
    p("00000C01", field),
    p("00000C02", image),
    p("00000C03", `${sdt}${t(" signs.")}`),
    p("00000C04", custom),
    p("00000C05", t("Plain ending.")),
    p(
      "00000C06",
      `<w:bookmarkStart w:id="1" w:name="bookmark"/><w:r><w:t>Section 1</w:t></w:r><w:bookmarkEnd w:id="1"/>`,
    ),
  ].join("");
  const leftBody = baseBody
    .replace("See ", "Read ")
    .replace("Logo ", "Mark ")
    .replace(" signs.", " executes.")
    .replace("Custom clause.", "Custom term.")
    .replace("Plain ending.", "Plain close.");
  const base = await bodyDoc(baseBody, true);
  const left = await bodyDoc(leftBody, true);
  const right = await bodyDoc(baseBody.replace("Plain ending.", "Plain ending stays."), true);
  await addStory(base, "word/header1.xml", "Header fee.");
  await addStory(left, "word/header1.xml", "Header fee changed.");
  await addStory(right, "word/header1.xml", "Header fee.");
  await addStory(base, "word/footer1.xml", "Footer page.");
  await addStory(left, "word/footer1.xml", "Footer page.");
  await addStory(right, "word/footer1.xml", "Footer page.");
  await addStory(base, "word/footnotes.xml", "Footnote text.", true);
  await addStory(left, "word/footnotes.xml", "Footnote text.", true);
  await addStory(right, "word/footnotes.xml", "Footnote text changed.", true);
  return {
    name: "18-fields-parts",
    base: await base.toBuffer(),
    left: await left.toBuffer(),
    right: await right.toBuffer(),
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    expectAuthors: ["Ann", "Left Counsel", "Right Counsel"],
    expectTrackedChanges: true,
  };
}

async function tableCase(): Promise<AdversarialCase> {
  const row = (ids: [string, string], a: string, b: string, paraIds = true): string =>
    `<w:tr><w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>${p(paraIds ? ids[0] : "00000000", t(a))}</w:tc><w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>${p(paraIds ? ids[1] : "00000000", t(b))}</w:tc></w:tr>`;
  const table = (rows: string): string =>
    `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid>${rows}</w:tbl>`;
  const baseRows = table(row(["00000E01", "00000E02"], "Cell alpha", "Cell beta") + row(["00000E03", "00000E04"], "Cell gamma", "Cell delta"));
  const base = `${p("00000E00", t("Before the table."))}${baseRows}${p("00000E05", t("After the table. Remove me not."))}${p("00000E06", t("Delete this body paragraph."))}`;
  const leftRows = table(
    row(["00000E01", "00000E02"], "Cell alpha revised", "Cell beta") +
      row(["00000E03", "00000E04"], "Cell gamma", "Cell delta") +
      row(["00000E07", "00000E08"], "Cell new", "Cell row"),
  );
  const left = `${p("00000E00", t("Before the table."))}${leftRows}${p("00000E05", t("After the table. Remove me not."))}`;
  const rightRows = table(row(["000000AA", "000000AB"], "Cell alpha", "Cell beta revised") + row(["000000AC", "000000AD"], "Cell gamma", "Cell delta"));
  const right = `${p("00000E10", t("Before the table."))}${rightRows}${p("00000E15", t("After the table. Remove me not."))}${p("00000E16", t("Delete this body paragraph."))}`;
  return {
    name: "19-tables",
    base: await (await bodyDoc(base)).toBuffer(),
    left: await (await bodyDoc(left)).toBuffer(),
    right: await (await bodyDoc(right)).toBuffer(),
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    expectAuthors: ["Left Counsel", "Right Counsel"],
    expectTrackedChanges: true,
  };
}

function p(id: string, innerOrText: string): string {
  const inner = innerOrText.startsWith("<") ? innerOrText : t(innerOrText);
  return `<w:p w14:paraId="${id}" w14:textId="${id}"><w:pPr><w:pStyle w:val="Normal"/></w:pPr>${inner}</w:p>`;
}

function item(id: string, text: string): string {
  return `<w:p w14:paraId="${id}" w14:textId="${id}">${numPr(0)}${t(text)}</w:p>`;
}

function t(text: string): string {
  return `<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function feeInner(tail: string): string {
  return [
    t("The fee is "),
    `<w:del w:id="1" w:author="Original Author" w:date="2026-01-10T08:30:00Z" w16du:dateUtc="2026-01-10T08:30:00Z"><w:r><w:delText xml:space="preserve">$10,000</w:delText></w:r></w:del>`,
    `<w:ins w:id="2" w:author="Original Author" w:date="2026-01-10T08:30:00Z" w16du:dateUtc="2026-01-10T08:30:00Z"><w:r><w:t xml:space="preserve">$12,000</w:t></w:r></w:ins>`,
    t(tail),
  ].join("");
}

function nestedMove(tail: string): string {
  return [
    `<w:ins w:id="5" w:author="Ann" w:date="2026-01-10T00:00:00Z" w16du:dateUtc="2026-01-10T00:00:00Z"><w:r><w:t xml:space="preserve">kept </w:t></w:r><w:del w:id="6" w:author="Ann" w:date="2026-01-10T00:00:00Z"><w:r><w:delText xml:space="preserve">inner</w:delText></w:r></w:del><w:r><w:t xml:space="preserve">text</w:t></w:r></w:ins>`,
    `<w:moveFrom w:id="7" w:author="Bo" w:date="2026-01-11T00:00:00Z"><w:r><w:delText xml:space="preserve">moved</w:delText></w:r></w:moveFrom>`,
    t(tail),
  ].join("");
}

function mathInner(symbol: string): string {
  return `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>${symbol}</m:t></m:r></m:oMath>${t(" equation")}`;
}

async function bodyDoc(body: string, rich = false): Promise<DocxFile> {
  const bytes = await buildDocx({ paragraphs: [{ paraId: "00000001", text: "x" }] });
  const file = await DocxFile.fromBuffer(bytes);
  let xml = (await file.text("word/document.xml")) ?? "";
  if (rich || body.includes("w16du:") || body.includes("wp:inline")) {
    xml = xml.replace(
      "<w:document ",
      `<w:document xmlns:w16du="http://schemas.microsoft.com/office/word/2023/wordml/word16du" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" `,
    );
    xml = xml.replace('mc:Ignorable="w14"', 'mc:Ignorable="w14 w16du"');
  }
  xml = xml.replace(
    /<w:body>[\s\S]*<\/w:body>/,
    `<w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body>`,
  );
  file.setText("word/document.xml", xml);
  if (body.includes("r:embed=\"rId9\"")) {
    file.setBytes("word/media/pixel.png", PNG);
    const types = (await file.text("[Content_Types].xml")) ?? "";
    file.setText("[Content_Types].xml", types.replace("<Default Extension=\"xml\"", `<Default Extension="png" ContentType="image/png"/><Default Extension="xml"`));
    const rels = (await file.text("word/_rels/document.xml.rels")) ?? "";
    file.setText(
      "word/_rels/document.xml.rels",
      rels.replace(
        "</Relationships>",
        `<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pixel.png"/></Relationships>`,
      ),
    );
  }
  return file;
}

async function addStory(file: DocxFile, path: string, text: string, footnote = false): Promise<void> {
  const para = p("00000D01", t(text));
  const xml = footnote
    ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1">${para}</w:footnote></w:footnotes>`
    : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">${para}</w:hdr>`.replace(
        path.includes("footer") ? "w:hdr" : "NO",
        path.includes("footer") ? "w:ftr" : "NO",
      );
  const headerXml = path.includes("footer")
    ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">${para}</w:ftr>`
    : path.includes("header")
      ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">${para}</w:hdr>`
      : xml;
  file.setText(path, headerXml);
  const partName = `/${path}`;
  const contentType = footnote
    ? "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"
    : path.includes("footer")
      ? "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
  const relType = footnote
    ? "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes"
    : path.includes("footer")
      ? "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer"
      : "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header";
  const types = (await file.text("[Content_Types].xml")) ?? "";
  if (!types.includes(`PartName="${partName}"`)) {
    file.setText("[Content_Types].xml", types.replace("</Types>", `<Override PartName="${partName}" ContentType="${contentType}"/></Types>`));
  }
  const rels = (await file.text("word/_rels/document.xml.rels")) ?? "";
  const target = path.replace("word/", "");
  let relId = new RegExp(`Id="(rId\\d+)" Type="${relType}" Target="${target}"`).exec(rels)?.[1];
  if (!relId) {
    const ids = [...rels.matchAll(/Id="rId(\d+)"/g)].map((match) => Number(match[1]));
    const next = Math.max(0, ...ids) + 1;
    relId = `rId${next}`;
    file.setText(
      "word/_rels/document.xml.rels",
      rels.replace("</Relationships>", `<Relationship Id="${relId}" Type="${relType}" Target="${target}"/></Relationships>`),
    );
  }
  let document = (await file.text("word/document.xml")) ?? "";
  if (footnote) {
    if (!document.includes("<w:footnoteReference")) {
      const run = `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>`;
      document = document.replace("</w:p>", `${run}</w:p>`);
    }
  } else {
    const tag = path.includes("footer") ? "w:footerReference" : "w:headerReference";
    if (!document.includes(`<${tag}`)) {
      const ref = `<${tag} w:type="default" r:id="${relId}"/>`;
      // sectPr children are ordered: headerReference, then footerReference, then pgSz.
      if (tag === "w:footerReference" && /<w:headerReference\b[^>]*\/>/.test(document)) {
        document = document.replace(/(<w:headerReference\b[^>]*\/>)/, `$1${ref}`);
      } else {
        document = document.replace("<w:sectPr>", `<w:sectPr>${ref}`);
      }
    }
  }
  file.setText("word/document.xml", document);
}

async function referencedPartsCase(authors: { leftAuthor: string; rightAuthor: string }): Promise<AdversarialCase> {
  const mark = `<w:bookmarkStart w:id="3" w:name="bookmark"/><w:r><w:t>Section 1</w:t></w:r><w:bookmarkEnd w:id="3"/>`;
  const ref = [
    `<w:r><w:t xml:space="preserve">See </w:t></w:r>`,
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r>`,
    `<w:r><w:instrText xml:space="preserve"> REF bookmark </w:instrText></w:r>`,
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>`,
    `<w:r><w:t>Section 1</w:t></w:r>`,
    `<w:r><w:fldChar w:fldCharType="end"/></w:r>`,
  ].join("");
  const body = (second: string, third: string): string =>
    [p("00001201", `${mark}${ref}`), p("00001202", t(second)), p("00001203", t(third))].join("");
  const base = await bodyDoc(body("Body stays.", "Tail stays."));
  const left = await bodyDoc(body("Body changed.", "Tail stays."));
  const right = await bodyDoc(body("Body stays.", "Tail changed."));
  await addStory(base, "word/header1.xml", "Header fee.");
  await addStory(left, "word/header1.xml", "Header fee changed.");
  await addStory(right, "word/header1.xml", "Header fee.");
  await addStory(base, "word/footer1.xml", "Footer page.");
  await addStory(left, "word/footer1.xml", "Footer page.");
  await addStory(right, "word/footer1.xml", "Footer page.");
  await addStory(base, "word/footnotes.xml", "Footnote text.", true);
  await addStory(left, "word/footnotes.xml", "Footnote text.", true);
  await addStory(right, "word/footnotes.xml", "Footnote text changed.", true);
  return {
    name: "21-referenced-parts",
    base: await base.toBuffer(),
    left: await left.toBuffer(),
    right: await right.toBuffer(),
    ...authors,
    expectAuthors: [authors.leftAuthor, authors.rightAuthor],
    expectTrackedChanges: true,
  };
}
