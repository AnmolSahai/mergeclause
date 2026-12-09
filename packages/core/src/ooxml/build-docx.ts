import { DocxFile } from "./docx-file.js";
import { commentEnds, commentStarts, textRun } from "./paragraphs.js";
import { CONTENT_TYPES, escapeAttr, escapeXml, REL_TYPES, wordDate } from "./xml.js";

export interface DocxParagraphInput {
  paraId: string;
  text?: string;
  /** Runs inside the paragraph, after pPr. Used for pre-existing tracked changes. */
  innerXml?: string;
  pPrXml?: string;
  commentIds?: string[];
}

export interface DocxCommentInput {
  id: string;
  author: string;
  date?: string;
  initials?: string;
  text: string;
  /** paraId of the paragraph stored inside the comment. */
  paraId: string;
}

export interface DocxPersonInput {
  author: string;
  userId?: string;
  providerId?: string;
}

export interface DocxBuildInput {
  paragraphs: DocxParagraphInput[];
  comments?: DocxCommentInput[];
  people?: DocxPersonInput[];
  /** Include a multilevel numbering part and expect paragraphs to carry numPr in pPrXml. */
  numbering?: boolean;
}

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const W14_NS = "http://schemas.microsoft.com/office/word/2010/wordml";
const R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const W15_NS = "http://schemas.microsoft.com/office/word/2012/wordml";

export async function buildDocx(input: DocxBuildInput): Promise<Uint8Array> {
  const comments = input.comments ?? [];
  const people = input.people ?? defaultPeople(comments);
  const file = DocxFile.create();
  const overrides = [
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`,
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>`,
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`,
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>`,
  ];
  const rels = [
    `<Relationship Id="rId1" Type="${REL_TYPES.styles}" Target="styles.xml"/>`,
  ];
  let rel = 2;
  if (input.numbering) {
    overrides.push(`<Override PartName="/word/numbering.xml" ContentType="${CONTENT_TYPES.numbering}"/>`);
    rels.push(`<Relationship Id="rId${rel}" Type="${REL_TYPES.numbering}" Target="numbering.xml"/>`);
    rel += 1;
    file.setText("word/numbering.xml", numberingXml());
  }
  if (comments.length > 0) {
    overrides.push(`<Override PartName="/word/comments.xml" ContentType="${CONTENT_TYPES.comments}"/>`);
    overrides.push(`<Override PartName="/word/commentsExtended.xml" ContentType="${CONTENT_TYPES.commentsExtended}"/>`);
    overrides.push(`<Override PartName="/word/people.xml" ContentType="${CONTENT_TYPES.people}"/>`);
    rels.push(`<Relationship Id="rId${rel}" Type="${REL_TYPES.comments}" Target="comments.xml"/>`);
    rel += 1;
    rels.push(`<Relationship Id="rId${rel}" Type="${REL_TYPES.commentsExtended}" Target="commentsExtended.xml"/>`);
    rel += 1;
    rels.push(`<Relationship Id="rId${rel}" Type="${REL_TYPES.people}" Target="people.xml"/>`);
    file.setText("word/comments.xml", commentsXml(comments));
    file.setText("word/commentsExtended.xml", commentsExtendedXml(comments));
    file.setText("word/people.xml", peopleXml(people));
  }
  file.setText("word/document.xml", documentXml(input.paragraphs));
  file.setText("word/styles.xml", stylesXml());
  file.setText("word/_rels/document.xml.rels", relsXml(rels));
  file.setText("[Content_Types].xml", contentTypesXml(overrides));
  file.setText("_rels/.rels", packageRelsXml());
  file.setText("docProps/core.xml", coreXml());
  file.setText("docProps/app.xml", appXml());
  await file.assertWellFormed();
  return file.toBuffer();
}

function documentXml(paragraphs: readonly DocxParagraphInput[]): string {
  const body = paragraphs.map(renderParagraph).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:w14="${W14_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w14"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
}

function renderParagraph(paragraph: DocxParagraphInput): string {
  const ids = paragraph.commentIds ?? [];
  const pPr = paragraph.pPrXml ?? `<w:pPr><w:pStyle w:val="Normal"/></w:pPr>`;
  const inner = paragraph.innerXml ?? textRun(paragraph.text ?? "", false);
  return `<w:p w14:paraId="${escapeAttr(paragraph.paraId)}" w14:textId="${escapeAttr(paragraph.paraId)}">${pPr}${commentStarts(ids)}${inner}${commentEnds(ids)}</w:p>`;
}

function commentsXml(comments: readonly DocxCommentInput[]): string {
  const items = comments
    .map((comment) => {
      const date = comment.date ? ` w:date="${escapeAttr(wordDate(comment.date))}"` : "";
      const initials = comment.initials ? ` w:initials="${escapeAttr(comment.initials)}"` : "";
      return `<w:comment w:id="${escapeAttr(comment.id)}" w:author="${escapeAttr(comment.author)}"${date}${initials}><w:p w14:paraId="${escapeAttr(comment.paraId)}" w14:textId="${escapeAttr(comment.paraId)}"><w:pPr><w:pStyle w:val="CommentText"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(comment.text)}</w:t></w:r></w:p></w:comment>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="${W_NS}" xmlns:w14="${W14_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w14">${items}</w:comments>`;
}

function commentsExtendedXml(comments: readonly DocxCommentInput[]): string {
  const items = comments.map((comment) => `<w15:commentEx w15:paraId="${escapeAttr(comment.paraId)}" w15:done="0"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w15:commentsEx xmlns:w15="${W15_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w15">${items}</w15:commentsEx>`;
}

function peopleXml(people: readonly DocxPersonInput[]): string {
  const items = people
    .map((person) => {
      const provider = person.providerId ?? "None";
      const user = person.userId ?? person.author;
      return `<w15:person w15:author="${escapeAttr(person.author)}"><w15:presenceInfo w15:providerId="${escapeAttr(provider)}" w15:userId="${escapeAttr(user)}"/></w15:person>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w15:people xmlns:w15="${W15_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w15">${items}</w15:people>`;
}

function defaultPeople(comments: readonly DocxCommentInput[]): DocxPersonInput[] {
  const seen = new Set<string>();
  const people: DocxPersonInput[] = [];
  for (const comment of comments) {
    if (seen.has(comment.author)) continue;
    seen.add(comment.author);
    people.push({ author: comment.author, providerId: "None", userId: comment.author });
  }
  return people;
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style><w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="Comment Text"/><w:basedOn w:val="Normal"/><w:link w:val="CommentTextChar"/><w:semiHidden/><w:unhideWhenUsed/></w:style><w:style w:type="character" w:styleId="CommentTextChar"><w:name w:val="Comment Text Char"/><w:basedOn w:val="DefaultParagraphFont"/><w:link w:val="CommentText"/><w:semiHidden/><w:unhideWhenUsed/></w:style><w:style w:type="character" w:styleId="CommentReference"><w:name w:val="Comment Reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:semiHidden/><w:unhideWhenUsed/></w:style></w:styles>`;
}

function numberingXml(): string {
  const level = (ilvl: string, fmt: string, text: string, left: string): string =>
    `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${left}" w:hanging="360"/></w:pPr></w:lvl>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="${W_NS}"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>${level("0", "decimal", "%1.", "720")}${level("1", "decimal", "%1.%2", "1080")}${level("2", "lowerLetter", "(%3)", "1440")}${level("3", "lowerRoman", "(%4)", "1800")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
}

function contentTypesXml(overrides: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.join("")}</Types>`;
}

function relsXml(rels: readonly string[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join("")}</Relationships>`;
}

function packageRelsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
}

function coreXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>Synthetic contract</dc:title><dc:creator>mergeclause</dc:creator><cp:lastModifiedBy>mergeclause</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">2026-01-15T00:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2026-01-15T00:00:00Z</dcterms:modified></cp:coreProperties>`;
}

function appXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>mergeclause</Application><Pages>1</Pages></Properties>`;
}

export function numPr(ilvl: number): string {
  return `<w:pPr><w:pStyle w:val="Normal"/><w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="1"/></w:numPr></w:pPr>`;
}
