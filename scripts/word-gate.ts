import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseDocx } from "../packages/core/src/parsers/docx-parser.ts";
import { mergeFiles } from "../packages/core/src/merge/three-way.ts";
import { generateAll } from "../torture-tests/generate.ts";

interface MergeSpec {
  name: string;
  left: string;
  right: string;
  leftAuthor: string;
  rightAuthor: string;
  expectAuthors: string[];
  expectTrackedChanges: boolean;
}

const root = join(process.cwd(), "torture-tests/out");
const fixtures = join(root, "fixtures");
const mergedDir = join(root, "merged");
const roundTripDir = join(root, "roundtrip");
await mkdir(mergedDir, { recursive: true });
await mkdir(roundTripDir, { recursive: true });
await generateAll(fixtures);

const specs: MergeSpec[] = [
  {
    name: "01-parallel-tax-privacy",
    left: "tax.docx",
    right: "privacy.docx",
    leftAuthor: "Tax Counsel",
    rightAuthor: "Privacy Counsel",
    expectAuthors: ["Tax Counsel", "Privacy Counsel"],
    expectTrackedChanges: true,
  },
  {
    name: "04-comments-both-sides",
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Tax Counsel",
    rightAuthor: "Privacy Counsel",
    expectAuthors: ["Tax Counsel", "Base Counsel"],
    expectTrackedChanges: true,
  },
  {
    name: "05-nested-numbering",
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    expectAuthors: ["Left Counsel", "Right Counsel"],
    expectTrackedChanges: true,
  },
  {
    name: "06-preexisting-tracked-change",
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left",
    rightAuthor: "Notice Counsel",
    expectAuthors: ["Original Author", "Notice Counsel"],
    expectTrackedChanges: true,
  },
  {
    name: "07-overlap-conflict",
    left: "left.docx",
    right: "right.docx",
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    expectAuthors: ["mergeclause"],
    expectTrackedChanges: false,
  },
];

const outputs: string[] = [];
for (const spec of specs) {
  const dir = join(fixtures, spec.name);
  const out = join(mergedDir, `${spec.name}.docx`);
  await mergeFiles({
    basePath: join(dir, "base.docx"),
    leftPath: join(dir, spec.left),
    rightPath: join(dir, spec.right),
    outPath: out,
    conflictsPath: join(mergedDir, `${spec.name}.conflicts.json`),
    leftAuthor: spec.leftAuthor,
    rightAuthor: spec.rightAuthor,
    date: "2026-01-15T00:00:00.000Z",
  });
  outputs.push(out);
}

const validator = execFileSync(
  "dotnet",
  ["run", "--project", "tools/ooxml-validate", "-c", "Release", "--", ...outputs],
  { encoding: "utf8" },
);
process.stdout.write(validator);
if (!outputs.every((file) => validator.includes(`OK ${file}`))) {
  throw new Error("Open XML SDK validator rejected a merge output");
}

for (const spec of specs) {
  const source = join(mergedDir, `${spec.name}.docx`);
  const converted = await libreOfficeRoundTrip(source, join(roundTripDir, spec.name));
  const parsed = await parseDocx(converted);
  const documentXml = (await parsed.file.text("word/document.xml")) ?? "";
  const commentsXml = (await parsed.file.text("word/comments.xml")) ?? "";
  const combined = `${documentXml}\n${commentsXml}`;
  if (spec.expectTrackedChanges && !/<w:ins\b/.test(documentXml) && !/<w:del\b/.test(documentXml)) {
    throw new Error(`${spec.name}: LibreOffice round-trip dropped tracked changes`);
  }
  for (const author of spec.expectAuthors) {
    if (!combined.includes(author)) {
      throw new Error(`${spec.name}: LibreOffice round-trip lost author ${author}`);
    }
  }
  process.stdout.write(`LO OK ${spec.name}\n`);
}

process.stdout.write("word gate passed\n");

async function libreOfficeRoundTrip(docx: string, outDir: string): Promise<string> {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), "lo-profile-"));
  try {
    execFileSync(
      "soffice",
      [
        "--headless",
        "--norestore",
        "--nolockcheck",
        "--nologo",
        `-env:UserInstallation=file://${profile}`,
        "--convert-to",
        "docx",
        "--outdir",
        outDir,
        docx,
      ],
      { stdio: "pipe", timeout: 180000 },
    );
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
  return join(outDir, basename(docx));
}
