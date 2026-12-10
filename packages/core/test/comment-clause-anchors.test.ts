import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { commentKey } from "../src/merge/comments.js";
import { mergeDocuments } from "../src/merge/three-way.js";
import { transformXml } from "../src/merge/revisions.js";
import { commentSpans } from "../src/merge/comment-place.js";
import { buildDocx, type DocxCommentInput, type DocxParagraphInput } from "../src/ooxml/build-docx.js";
import { extractParagraphPlainText, sliceParagraphs } from "../src/ooxml/paragraphs.js";
import { parseDocx, parseDocxBuffer, type ParsedDocx } from "../src/parsers/docx-parser.js";
import { adversarialCases } from "../../../torture-tests/adversarial.ts";
import { generateAll } from "../../../torture-tests/generate.ts";

const DATE = "2026-01-15T00:00:00Z";

interface Located {
  id: string;
  paraId?: string;
  occurrence: number;
  accepted: string;
  span: string;
}

function located(xml: string): Located[] {
  const seen = new Map<string, number>();
  const found: Located[] = [];
  for (const slice of sliceParagraphs(xml)) {
    const key = slice.paraId ?? "";
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    const accepted = extractParagraphPlainText(slice.xml).accepted;
    for (const span of commentSpans(slice.xml)) {
      found.push({
        id: span.id,
        ...(slice.paraId ? { paraId: slice.paraId } : {}),
        occurrence,
        accepted,
        span: accepted.slice(span.start, span.end),
      });
    }
  }
  return found;
}

async function doc(paragraphs: DocxParagraphInput[], comments: DocxCommentInput[]): Promise<ParsedDocx> {
  return parseDocxBuffer(
    await buildDocx({
      paragraphs,
      comments,
      people: comments.map((comment) => ({ author: comment.author, providerId: "None", userId: comment.author })),
    }),
  );
}

async function merge(base: ParsedDocx, left: ParsedDocx, right: ParsedDocx) {
  const result = await mergeDocuments({
    base,
    left,
    right,
    leftAuthor: "Left",
    rightAuthor: "Right",
    date: DATE,
  });
  const out = await parseDocxBuffer(result.docx);
  const xml = (await out.file.text("word/document.xml")) ?? "";
  return { result, out, xml };
}

describe("comment anchors follow the source clause", () => {
  it("keeps a comment on the second paragraph when paraIds are duplicated", async () => {
    const comments: DocxCommentInput[] = [{ id: "1", author: "Left", text: "On the second copy.", paraId: "0000B010" }];
    const base = await doc(
      [
        { paraId: "00000064", text: "First clause stays." },
        { paraId: "00000064", text: "Second clause stays." },
      ],
      [],
    );
    const left = await doc(
      [
        { paraId: "00000064", text: "First clause stays." },
        { paraId: "00000064", text: "Second clause edited.", commentIds: ["1"] },
      ],
      comments,
    );
    const right = await doc(
      [
        { paraId: "00000064", text: "First clause stays." },
        { paraId: "00000064", text: "Second clause stays." },
      ],
      [],
    );
    const merged = await merge(base, left, right);
    const anchors = located(merged.xml).filter((item) => item.accepted.includes("Second") || item.accepted.includes("First"));
    expect(anchors.map((item) => item.occurrence)).toEqual([1]);
    expect(anchors[0]?.accepted).toContain("Second clause edited");
    expect(located(transformXml(merged.xml, "accept")).filter((item) => item.id === anchors[0]?.id)[0]?.occurrence).toBe(1);
    expect(located(transformXml(merged.xml, "reject")).filter((item) => item.id === anchors[0]?.id)[0]?.accepted).toBe(
      "Second clause stays.",
    );
  });

  it("keeps a comment on a clause whose paraId was regenerated", async () => {
    const comments: DocxCommentInput[] = [{ id: "1", author: "Left", text: "Confirm tax gross-up.", paraId: "0000B010" }];
    const base = await doc([{ paraId: "AAAA0001", text: "5. Taxes. Each party bears its own taxes." }], []);
    const left = await doc(
      [{ paraId: "BBBB0009", text: "5. Taxes. Each party bears its own taxes, except the gross-up.", commentIds: ["1"] }],
      comments,
    );
    const right = await doc([{ paraId: "AAAA0001", text: "5. Taxes. Each party bears its own taxes." }], []);
    const merged = await merge(base, left, right);
    const anchors = located(merged.xml);
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.paraId).toBe("AAAA0001");
    expect(anchors[0]?.accepted).toContain("gross-up");
    expect(anchors[0]?.span).toBe(anchors[0]?.accepted);
  });

  it("keeps a moved clause's comment on that clause", async () => {
    const comments: DocxCommentInput[] = [{ id: "1", author: "Left", text: "Confirm tax gross-up.", paraId: "0000B010" }];
    const base = await doc(
      [
        { paraId: "00000001", text: "1. Fees. Fees are $10,000 per year." },
        { paraId: "00000002", text: "5. Taxes. Each party bears its own taxes." },
      ],
      [],
    );
    const left = await doc(
      [
        { paraId: "00000002", text: "5. Taxes. Each party bears its own taxes, except sales taxes.", commentIds: ["1"] },
        { paraId: "00000001", text: "1. Fees. Fees are $10,000 per year." },
      ],
      comments,
    );
    const right = base;
    const merged = await merge(base, left, right);
    const anchor = located(merged.xml)[0];
    expect(anchor?.paraId).toBe("00000002");
    expect(anchor?.accepted).toContain("sales taxes");
    expect(anchor?.accepted).not.toContain("Fees are");
    expect(located(transformXml(merged.xml, "reject"))[0]?.paraId).toBe("00000002");
  });

  it("keeps a comment on a newly inserted clause", async () => {
    const comments: DocxCommentInput[] = [{ id: "1", author: "Left", text: "Confirm tax gross-up.", paraId: "0000B010" }];
    const base = await doc(
      [
        { paraId: "00000001", text: "Fees stay." },
        { paraId: "00000002", text: "End." },
      ],
      [],
    );
    const left = await doc(
      [
        { paraId: "00000001", text: "Fees stay." },
        { paraId: "0000000A", text: "5. Taxes. Customer pays the gross-up.", commentIds: ["1"] },
        { paraId: "00000002", text: "End." },
      ],
      comments,
    );
    const merged = await merge(base, left, base);
    const anchor = located(merged.xml)[0];
    expect(anchor?.accepted).toBe("5. Taxes. Customer pays the gross-up.");
    expect(located(transformXml(merged.xml, "accept"))[0]?.accepted).toBe("5. Taxes. Customer pays the gross-up.");
    expect(located(transformXml(merged.xml, "reject"))).toEqual([]);
  });

  it("keeps a partial comment on the same text span", async () => {
    const marked = (on: boolean): string =>
      `<w:r><w:t xml:space="preserve">5. Taxes. Each party bears its own taxes</w:t></w:r>` +
      (on ? `<w:commentRangeStart w:id="1"/>` : "") +
      `<w:r><w:t xml:space="preserve">, except sales taxes which Customer shall pay</w:t></w:r>` +
      (on
        ? `<w:commentRangeEnd w:id="1"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="1"/></w:r>`
        : "") +
      `<w:r><w:t xml:space="preserve">.</w:t></w:r>`;
    const comments: DocxCommentInput[] = [{ id: "1", author: "Left", text: "Confirm tax gross-up.", paraId: "0000B010" }];
    const base = await doc([{ paraId: "00000025", text: "5. Taxes. Each party bears its own taxes." }], []);
    const left = await doc([{ paraId: "00000025", innerXml: marked(true) }], comments);
    const right = await doc([{ paraId: "00000025", text: "5. Taxes. Each party bears its own taxes." }], []);
    const merged = await merge(base, left, right);
    const anchor = located(merged.xml)[0];
    expect(anchor?.span).toBe(", except sales taxes which Customer shall pay");
    expect(anchor?.accepted.startsWith("5. Taxes. Each party bears its own taxes")).toBe(true);
    const accepted = located(transformXml(merged.xml, "accept"))[0];
    expect(accepted?.span).toBe(", except sales taxes which Customer shall pay");
    const rejected = located(transformXml(merged.xml, "reject"))[0];
    expect(rejected?.paraId).toBe("00000025");
    expect(rejected?.accepted).toBe("5. Taxes. Each party bears its own taxes.");
  });
});

describe("fixture comment anchors survive accept and reject", () => {
  let fixtureRoot = "";

  beforeAll(async () => {
    fixtureRoot = await mkdtemp(join(tmpdir(), "mergeclause-anchors-"));
    await generateAll(fixtureRoot);
  });

  it("keeps every input comment on its source clause", async () => {
    const cases = await adversarialCases();
    const specs: Array<{ name: string; base: ParsedDocx; left: ParsedDocx; right: ParsedDocx }> = [];
    for (const name of ["04-comments-both-sides", "07-overlap-conflict"]) {
      specs.push({
        name,
        base: await parseDocx(join(fixtureRoot, name, "base.docx")),
        left: await parseDocx(join(fixtureRoot, name, "left.docx")),
        right: await parseDocx(join(fixtureRoot, name, "right.docx")),
      });
    }
    for (const item of cases) {
      specs.push({
        name: item.name,
        base: await parseDocxBuffer(item.base),
        left: await parseDocxBuffer(item.left),
        right: await parseDocxBuffer(item.right),
      });
    }
    specs.push({
      name: "09-real-world-msa",
      base: await parseDocx(join("torture-tests/09-real-world-msa", "base.docx")),
      left: await parseDocx(join("torture-tests/09-real-world-msa", "left.docx")),
      right: await parseDocx(join("torture-tests/09-real-world-msa", "right.docx")),
    });
    const failures: string[] = [];
    for (const spec of specs) {
      failures.push(...(await anchorFailures(spec.name, spec.base, spec.left, spec.right)));
    }
    expect(failures).toEqual([]);
  });
});

async function anchorFailures(name: string, base: ParsedDocx, left: ParsedDocx, right: ParsedDocx): Promise<string[]> {
  const merged = await mergeDocuments({
    base,
    left,
    right,
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    date: DATE,
  });
  const out = await parseDocxBuffer(merged.docx);
  const xml = (await out.file.text("word/document.xml")) ?? "";
  const commentsXml = (await out.file.text("word/comments.xml")) ?? "";
  const failures: string[] = [];
  const views = [
    ["merged", xml],
    ["accept", transformXml(xml, "accept")],
    ["reject", transformXml(xml, "reject")],
  ] as const;
  const sources = [
    ["base", (await base.file.text("word/document.xml")) ?? "", base],
    ["left", (await left.file.text("word/document.xml")) ?? "", left],
    ["right", (await right.file.text("word/document.xml")) ?? "", right],
  ] as const;
  for (const [mode, view] of views) {
    const places = located(view);
    for (const [side, sourceXml, parsed] of sources) {
      for (const source of located(sourceXml)) {
        const model = parsed.ast.comments.find((comment) => comment.id === source.id);
        if (!model) continue;
        const output = out.ast.comments.find((comment) => commentKey(comment) === commentKey(model));
        if (!output) {
          failures.push(`${name} ${mode} ${side} lost ${model.author}: ${model.text}`);
          continue;
        }
        const found = places.filter((item) => item.id === output.id);
        const baseIds = new Set(base.ast.clauses.map((clause) => clause.paraId));
        if (!source.paraId || !baseIds.has(source.paraId)) {
          if (mode === "reject") continue;
          if (!found.some((item) => item.accepted === source.accepted && item.span === source.span)) {
            failures.push(`${name} ${mode} ${side} insert ${model.text} -> ${found.map((item) => item.accepted).join(" | ")}`);
          }
          continue;
        }
        const same = found.find((item) => item.paraId === source.paraId && item.occurrence === source.occurrence);
        if (!same) {
          failures.push(
            `${name} ${mode} ${side} ${model.author} expected ${source.paraId}#${source.occurrence} (${source.accepted.slice(0, 60)}) got ${found.map((item) => `${item.paraId}#${item.occurrence}:${item.accepted.slice(0, 40)}`).join(" | ") || "missing"}`,
          );
          continue;
        }
        if (same.accepted === source.accepted && same.span !== source.span) {
          failures.push(`${name} ${mode} ${side} span ${JSON.stringify(same.span)} != ${JSON.stringify(source.span)}`);
        }
      }
    }
    if (mode !== "reject" && commentsXml && places.length === 0 && out.ast.comments.length > 0) {
      failures.push(`${name} ${mode} comments are unanchored`);
    }
  }
  return failures;
}
