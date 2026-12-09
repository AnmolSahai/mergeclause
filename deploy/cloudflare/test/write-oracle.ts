import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatSemanticDiff,
  formatViolations,
  lintDocument,
  mergeDocuments,
  parseDocxBuffer,
  parsePdfBytes,
  parsePlaybook,
  semanticDiff,
} from "../../../packages/core/src/index.ts";
import { generateAll } from "../../../torture-tests/generate.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../../..");
const outDir = join(here, "oracle");

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/** pdf.js may detach the buffer it is given. Encode a copy made before that. */
function copyBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "mergeclause-oracle-"));
  await generateAll(root);
  const case02Left = copyBytes(new Uint8Array(await readFile(join(root, "02-sneaky-pdf-return/msa.docx"))));
  const case02Right = copyBytes(new Uint8Array(await readFile(join(root, "02-sneaky-pdf-return/return.pdf"))));
  const case02 = semanticDiff(await parseDocxBuffer(case02Left.slice()).then((parsed) => parsed.ast), await parsePdfBytes(case02Right.slice()), {
    leftLabel: "msa.docx",
    rightLabel: "return.pdf",
    semantic: true,
  });

  const case09Dir = join(repoRoot, "torture-tests/09-real-world-msa");
  const base = copyBytes(new Uint8Array(await readFile(join(case09Dir, "base.docx"))));
  const left = copyBytes(new Uint8Array(await readFile(join(case09Dir, "left.docx"))));
  const right = copyBytes(new Uint8Array(await readFile(join(case09Dir, "right.docx"))));
  const baseDoc = await parseDocxBuffer(base.slice());
  const leftDoc = await parseDocxBuffer(left.slice());
  const rightDoc = await parseDocxBuffer(right.slice());
  const case09Diff = semanticDiff(baseDoc.ast, leftDoc.ast, {
    leftLabel: "base.docx",
    rightLabel: "left.docx",
    semantic: true,
  });
  const date = "2026-01-15T00:00:00.000Z";
  const merged = await mergeDocuments({
    base: baseDoc,
    left: leftDoc,
    right: rightDoc,
    leftAuthor: "Tax Counsel",
    rightAuthor: "Privacy Counsel",
    date,
  });

  const violationsDoc = copyBytes(new Uint8Array(await readFile(join(root, "08-playbook/violations.docx"))));
  const rules = await readFile(join(repoRoot, "torture-tests/playbook.yaml"), "utf8");
  const violations = lintDocument((await parseDocxBuffer(violationsDoc.slice())).ast, parsePlaybook(rules));

  const oracle = {
    case02: {
      leftName: "msa.docx",
      leftBase64: b64(case02Left),
      rightName: "return.pdf",
      rightBase64: b64(case02Right),
      text: `${formatSemanticDiff(case02)}\n`,
    },
    case09Diff: {
      leftName: "base.docx",
      leftBase64: b64(base),
      rightName: "left.docx",
      rightBase64: b64(left),
      text: `${formatSemanticDiff(case09Diff)}\n`,
    },
    case09Merge: {
      baseName: "base.docx",
      baseBase64: b64(base),
      leftName: "left.docx",
      leftBase64: b64(left),
      rightName: "right.docx",
      rightBase64: b64(right),
      leftAuthor: "Tax Counsel",
      rightAuthor: "Privacy Counsel",
      date,
      docxBase64: b64(copyBytes(merged.docx)),
      conflicts: merged.conflicts,
    },
    lint: {
      name: "violations.docx",
      docBase64: b64(violationsDoc),
      rules,
      text: `${formatViolations(violations)}\n`,
      violations,
    },
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "cases.json"), `${JSON.stringify(oracle)}\n`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
