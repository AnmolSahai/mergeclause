import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { mergeFiles } from "../packages/core/src/merge/three-way.ts";
import { listNumberingForParagraphs } from "../packages/core/src/ooxml/word-numbering.ts";
import { DocxFile } from "../packages/core/src/ooxml/docx-file.ts";
import { extractParagraphPlainText, sliceParagraphs } from "../packages/core/src/ooxml/paragraphs.ts";
import { commentSpans } from "../packages/core/src/merge/comment-place.ts";
import { generateAll } from "../torture-tests/generate.ts";
import { writeAdversarial } from "../torture-tests/adversarial.ts";

const DATE = "2026-01-15T00:00:00.000Z";
const outDir = join(process.cwd(), "torture-tests/out/word-check-v3");
const zipPath = "/opt/cursor/artifacts/mergeclause-word-check-v3.zip";

interface Spec {
  name: string;
  dir: string;
  left: string;
  right: string;
  leftAuthor: string;
  rightAuthor: string;
  note: string;
}

const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const fixtures = join(process.cwd(), "torture-tests/out/word-check-fixtures");
await mkdir(fixtures, { recursive: true });
await mkdir(outDir, { recursive: true });
await generateAll(fixtures);
await writeAdversarial(fixtures);

const specs: Spec[] = [
  {
    name: "01-parallel-tax-privacy",
    dir: join(fixtures, "01-parallel-tax-privacy"),
    left: "tax.docx",
    right: "privacy.docx",
    leftAuthor: "Tax Counsel",
    rightAuthor: "Privacy Counsel",
    note: "Tax and privacy edits are both tracked changes. Services, fees, liability, and governing law match the base.",
  },
  {
    name: "04-comments-both-sides",
    dir: join(fixtures, "04-comments-both-sides"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Tax Counsel",
    rightAuthor: "Privacy Counsel",
    note: "Three comments. Base Counsel is on §3 Governing law. Privacy Counsel is on §2 Privacy. Tax Counsel's \"Confirm tax gross-up.\" is on §5 Taxes, the same clause and span as in left.docx, not on §1 Fees.",
  },
  {
    name: "05-nested-numbering",
    dir: join(fixtures, "05-nested-numbering"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    note: "The second item at the 4th nesting level (ilvl 3, lower-roman, lvlText `(%4)`) is labeled (ii) by Word. It is not a \"second (iv)-level item\". mergeclause's full label, which also shows the ancestor levels, is 1.1(a)(ii). The R&D edit is escaped. The other numbered paragraphs match the base.",
  },
  {
    name: "06-preexisting-tracked-change",
    dir: join(fixtures, "06-preexisting-tracked-change"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left",
    rightAuthor: "Notice Counsel",
    note: "The fee paragraph that already had revision ids 1 and 2 matches the base. The notice edit uses later ids.",
  },
  {
    name: "07-overlap-conflict",
    dir: join(fixtures, "07-overlap-conflict"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    note: "The overlapping liability edit is one conflict comment. The base sentence stays.",
  },
  {
    name: "09-real-world-msa",
    dir: join(process.cwd(), "torture-tests/09-real-world-msa"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Tax Counsel",
    rightAuthor: "Privacy Counsel",
    note: "Common Paper Cloud Service Agreement (CC BY 4.0), saved by Microsoft Word. Tax and privacy edits land in the existing runs. The pilot length overlaps and becomes one conflict comment.",
  },
  {
    name: "10-sentence-overlap",
    dir: join(fixtures, "10-sentence-overlap"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    note: "Both sides edited the same sentence. The base sentence stays, with one conflict comment. No third wording is invented.",
  },
  {
    name: "12-preexisting-edit",
    dir: join(fixtures, "12-preexisting-edit"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    note: "Original Author's fee revision stays. Left Counsel's later edit is tracked on top of it.",
  },
  {
    name: "18-fields-parts",
    dir: join(fixtures, "18-fields-parts"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    note: "The header, footer, and footnote are referenced (sectPr headerReference and footerReference, and a footnoteReference run), so Word should display them. The REF field targets the bookmark named \"bookmark\", which wraps \"Section 1\". The field has one end marker; Accept All keeps that end marker, the inline picture, and the content control. Word will strip the w:customXml wrapper on save and keep the contents. mergeclause writes that warning to stderr and to conflicts.json `warnings`. That is Word's behavior since the 2009 i4i ruling, not a failed merge.",
  },
  {
    name: "19-tables",
    dir: join(fixtures, "19-tables"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    note: "Cell edits and a new row are tracked. The paragraphs around the table stay.",
  },
  {
    name: "20-paragraph-mark",
    dir: join(fixtures, "20-paragraph-mark"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    note: "The deleted paragraph is a paragraph-mark deletion. Accept All leaves the kept paragraph only.",
  },
  {
    name: "21-referenced-parts",
    dir: join(fixtures, "21-referenced-parts"),
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    note: "Header, footer, and footnote are referenced from sectPr and a footnoteReference, and each part's text is merged. REF bookmark resolves to the bookmark named \"bookmark\" around \"Section 1\".",
  },
];

const produced: string[] = [];
for (const spec of specs) {
  const docx = join(outDir, `${spec.name}.docx`);
  const conflicts = join(outDir, `${spec.name}.conflicts.json`);
  await mergeFiles({
    basePath: join(spec.dir, "base.docx"),
    leftPath: join(spec.dir, spec.left),
    rightPath: join(spec.dir, spec.right),
    outPath: docx,
    conflictsPath: conflicts,
    leftAuthor: spec.leftAuthor,
    rightAuthor: spec.rightAuthor,
    date: DATE,
  });
  produced.push(docx);
}

const dotnet = process.env.DOTNET_ROOT ? join(process.env.DOTNET_ROOT, "dotnet") : "dotnet";
const validator = execFileSync(dotnet, ["run", "--project", "tools/ooxml-validate", "-c", "Release", "--", ...produced], {
  encoding: "utf8",
});
process.stdout.write(validator);
if (!produced.every((file) => validator.includes(`OK ${file}`))) {
  throw new Error("Open XML SDK validator rejected a word-check file");
}

const numberingNote = await numberingProof(join(outDir, "05-nested-numbering.docx"));
const commentNote = await commentProof(join(outDir, "04-comments-both-sides.docx"));
const lines = [
  "# mergeclause Word check v3",
  "",
  `Built from \`${sha}\`. Open each \`.docx\` in desktop Microsoft Word. A \`*.conflicts.json\` file next to a document is the merge's conflict list and \`warnings\` array.`,
  "",
  numberingNote,
  "",
  commentNote,
  "",
];
for (const spec of specs) {
  lines.push(`## ${spec.name}.docx`, "", spec.note, "");
}
lines.push(
  "## customXml",
  "",
  "18-fields-parts.docx contains `w:customXml`. Word will strip that wrapper on save and keep the text inside it. mergeclause reports the same fact as a warning. It does not remove the wrapper.",
  "",
);
await writeFile(join(outDir, "MANIFEST.md"), `${lines.join("\n")}`);

await rm(zipPath, { force: true });
await mkdir("/opt/cursor/artifacts", { recursive: true });
execFileSync("zip", ["-r", zipPath, "."], { cwd: outDir, stdio: "inherit" });
process.stdout.write(`wrote ${zipPath}\n`);

async function numberingProof(path: string): Promise<string> {
  const file = await DocxFile.open(path);
  const xml = (await file.text("word/document.xml")) ?? "";
  const numbering = await file.text("word/numbering.xml");
  const paragraphs = sliceParagraphs(xml);
  const labels = listNumberingForParagraphs(
    paragraphs.map((paragraph) => paragraph.xml),
    numbering,
  );
  const second = paragraphs
    .map((paragraph, index) => ({ paragraph, label: labels[index]?.label }))
    .filter((item) => item.paragraph.xml.includes('w:ilvl w:val="3"'));
  const shown = second.map((item) => `${item.label ?? "?"} ${extractParagraphPlainText(item.paragraph.xml).accepted}`).join("; ");
  return `Numbering check: the ilvl 3 items are ${shown}. Word displays only the level's own number, so the second of those items is (ii).`;
}

async function commentProof(path: string): Promise<string> {
  const file = await DocxFile.open(path);
  const xml = (await file.text("word/document.xml")) ?? "";
  const comments = (await file.text("word/comments.xml")) ?? "";
  const rows: string[] = [];
  for (const match of comments.matchAll(/<w:comment\b[^>]*w:id="([^"]+)"[^>]*w:author="([^"]+)"[^>]*>([\s\S]*?)<\/w:comment>/g)) {
    const id = match[1] ?? "";
    const author = match[2] ?? "";
    const text = (match[3] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const host = sliceParagraphs(xml).find((paragraph) =>
      commentSpans(paragraph.xml).some((span) => span.id === id),
    );
    const hostText = host ? extractParagraphPlainText(host.xml).accepted : "(unanchored)";
    rows.push(`${author}: ${text} → ${hostText}`);
  }
  return `Comment anchors: ${rows.join(" | ")}`;
}
