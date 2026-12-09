import { describe, expect, it } from "vitest";
import { buildDocx } from "../src/ooxml/build-docx.js";
import { DocxFile } from "../src/ooxml/docx-file.js";
import {
  auditCommentPackage,
  renderCommentsExtendedXml,
  renderCommentsExtensibleXml,
  renderCommentsIdsXml,
  renderCommentsXml,
  renderPeopleXml,
} from "../src/merge/comments.js";
import { rewriteParagraphText } from "../src/merge/run-edit.js";
import type { CommentPackageParts } from "../src/merge/comments.js";

describe("comment anchors", () => {
  it("matches Word's range, reference run, and last-paragraph ids", async () => {
    const bytes = await buildDocx({
      paragraphs: [
        { paraId: "00000001", text: "Services stay.", commentIds: [] },
        { paraId: "00000002", text: "Liability shall not exceed twelve months.", commentIds: ["0", "1"] },
      ],
      comments: [
        { id: "0", author: "Left Counsel", text: "Eighteen months.", paraId: "00A00001", date: "2026-01-15T00:00:00Z" },
        { id: "1", author: "Right Counsel", text: "Six months.", paraId: "00A00002", date: "2026-01-15T00:00:00Z" },
      ],
    });
    const file = await DocxFile.fromBuffer(bytes);
    const issues = auditCommentPackage(await partsOf(file));
    expect(issues).toEqual([]);
    const documentXml = (await file.text("word/document.xml")) ?? "";
    const liability = documentXml.slice(documentXml.indexOf('w14:paraId="00000002"'));
    expect(liability.indexOf('commentRangeStart w:id="0"')).toBeLessThan(liability.indexOf("twelve months"));
    expect(liability.indexOf("twelve months")).toBeLessThan(liability.indexOf('commentRangeEnd w:id="0"'));
    expect(liability.indexOf('commentRangeEnd w:id="0"')).toBeLessThan(liability.indexOf('commentReference w:id="0"'));
    expect(liability.indexOf('commentRangeEnd w:id="1"')).toBeLessThan(liability.indexOf('commentReference w:id="1"'));
    const commentsXml = (await file.text("word/comments.xml")) ?? "";
    expect(commentsXml).toContain("<w:annotationRef/>");
    const extended = (await file.text("word/commentsExtended.xml")) ?? "";
    expect(extended).toContain('w15:paraId="00A00001"');
    expect(extended).toContain('w15:paraId="00A00002"');
  });

  it("points commentsExtended and commentsIds at the last comment paragraph", () => {
    const comment = {
      id: "4",
      author: "Base Counsel",
      text: "second paragraph",
      paraId: "BBBBBBBB",
      paragraphParaIds: ["AAAAAAAA", "BBBBBBBB"],
      paragraphTexts: ["first paragraph", "second paragraph"],
      date: "2026-01-15T00:00:00Z",
    };
    const commentsXml = renderCommentsXml([comment]);
    expect(commentsXml.indexOf('w14:paraId="AAAAAAAA"')).toBeLessThan(commentsXml.indexOf("first paragraph"));
    expect(commentsXml.indexOf("first paragraph")).toBeLessThan(commentsXml.indexOf('w14:paraId="BBBBBBBB"'));
    expect(commentsXml.indexOf("<w:annotationRef/>")).toBeLessThan(commentsXml.indexOf("first paragraph"));
    const extended = renderCommentsExtendedXml([comment]);
    expect(extended).toContain('w15:paraId="BBBBBBBB"');
    expect(extended).not.toContain("AAAAAAAA");
    const ids = renderCommentsIdsXml([comment]);
    expect(ids).toContain('w16cid:paraId="BBBBBBBB"');
    const durable = /w16cid:durableId="([^"]+)"/.exec(ids)?.[1] ?? "";
    expect(durable).toMatch(/^[0-9A-F]{8}$/);
    expect(renderCommentsExtensibleXml([comment])).toContain(`w16cex:durableId="${durable}"`);
    const people = renderPeopleXml([{ author: "Base Counsel" }]);
    const documentXml =
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>` +
      `<w:commentRangeStart w:id="4"/><w:r><w:t>Clause.</w:t></w:r>` +
      `<w:commentRangeEnd w:id="4"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="4"/></w:r>` +
      `</w:p></w:body></w:document>`;
    expect(
      auditCommentPackage({
        documentXml,
        commentsXml,
        commentsExtendedXml: extended,
        commentsIdsXml: ids,
        commentsExtensibleXml: renderCommentsExtensibleXml([comment]),
        peopleXml: people,
        contentTypesXml: contentTypes(),
        relsXml: rels(),
      }),
    ).toEqual([]);
  });

  it("rejects a commentReference that precedes its range end", () => {
    const comment = { id: "0", author: "A", text: "Note.", paraId: "00A00001" };
    const issues = auditCommentPackage({
      documentXml:
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>` +
        `<w:r><w:commentReference w:id="0"/></w:r><w:commentRangeStart w:id="0"/><w:r><w:t>Text.</w:t></w:r><w:commentRangeEnd w:id="0"/>` +
        `</w:p></w:body></w:document>`,
      commentsXml: renderCommentsXml([comment]),
      commentsExtendedXml: renderCommentsExtendedXml([comment]),
      commentsIdsXml: renderCommentsIdsXml([comment]),
      commentsExtensibleXml: renderCommentsExtensibleXml([comment]),
      peopleXml: renderPeopleXml([{ author: "A" }]),
      contentTypesXml: contentTypes(),
      relsXml: rels(),
    });
    expect(issues.some((issue) => issue.includes("commentReference"))).toBe(true);
  });
});

describe("run-level edits", () => {
  it("edits inside a fragmented run and keeps proofErr, bookmarks, rsid, and comment marks", () => {
    const original =
      `<w:p w:rsidR="00AA1111" w14:paraId="00000009"><w:pPr><w:pStyle w:val="Normal"/></w:pPr>` +
      `<w:proofErr w:type="spellStart"/>` +
      `<w:r w:rsidR="00BB2222"><w:rPr><w:i/></w:rPr><w:t>Hello</w:t></w:r>` +
      `<w:proofErr w:type="spellEnd"/>` +
      `<w:bookmarkStart w:id="7" w:name="_Ref9"/>` +
      `<w:r w:rsidR="00CC3333"><w:t xml:space="preserve"> world</w:t></w:r>` +
      `<w:bookmarkEnd w:id="7"/>` +
      `<w:commentRangeStart w:id="0"/>` +
      `<w:r w:rsidR="00DD4444"><w:t xml:space="preserve"> today</w:t></w:r>` +
      `<w:commentRangeEnd w:id="0"/>` +
      `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r>` +
      `</w:p>`;
    const edited = rewriteParagraphText(original, "Hello worlds today", "Tax Counsel", "2026-01-15T00:00:00Z");
    expect(edited).toContain('w:rsidR="00AA1111"');
    expect(edited).toContain('w:rsidR="00BB2222"');
    expect(edited).toContain('<w:proofErr w:type="spellStart"/>');
    expect(edited).toContain('<w:proofErr w:type="spellEnd"/>');
    expect(edited).toContain('<w:bookmarkStart w:id="7" w:name="_Ref9"/>');
    expect(edited).toContain('<w:bookmarkEnd w:id="7"/>');
    expect(edited).toContain('<w:commentRangeStart w:id="0"/>');
    expect(edited).toContain('<w:commentRangeEnd w:id="0"/>');
    expect(edited).toContain('<w:commentReference w:id="0"/>');
    expect(edited.indexOf("commentRangeEnd")).toBeLessThan(edited.indexOf("commentReference"));
    expect(edited).toContain('w:author="Tax Counsel"');
    expect(edited.indexOf("> world<")).toBeLessThan(edited.indexOf(">s<"));
    expect(edited.indexOf(">s<")).toBeLessThan(edited.indexOf("bookmarkEnd"));
    expect(edited.indexOf("spellEnd")).toBeLessThan(edited.indexOf("> world<"));
    expect(edited).toContain('w:rsidR="00CC3333"');
    expect(edited.startsWith('<w:p w:rsidR="00AA1111"')).toBe(true);
  });
});

async function partsOf(file: DocxFile): Promise<CommentPackageParts> {
  const part = async (path: string): Promise<string> => (await file.text(path)) ?? "";
  return {
    documentXml: await part("word/document.xml"),
    commentsXml: await part("word/comments.xml"),
    commentsExtendedXml: await part("word/commentsExtended.xml"),
    commentsIdsXml: await part("word/commentsIds.xml"),
    commentsExtensibleXml: await part("word/commentsExtensible.xml"),
    peopleXml: await part("word/people.xml"),
    contentTypesXml: await part("[Content_Types].xml"),
    relsXml: await part("word/_rels/document.xml.rels"),
  };
}

function contentTypes(): string {
  return `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>` +
    `<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/>` +
    `<Override PartName="/word/commentsIds.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml"/>` +
    `<Override PartName="/word/commentsExtensible.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml"/>` +
    `<Override PartName="/word/people.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml"/>` +
    `</Types>`;
}

function rels(): string {
  return `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.microsoft.com/office/2011/relationships/commentsExtended" Target="commentsExtended.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.microsoft.com/office/2016/09/relationships/commentsIds" Target="commentsIds.xml"/>` +
    `<Relationship Id="rId4" Type="http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible" Target="commentsExtensible.xml"/>` +
    `<Relationship Id="rId5" Type="http://schemas.microsoft.com/office/2011/relationships/people" Target="people.xml"/>` +
    `</Relationships>`;
}
