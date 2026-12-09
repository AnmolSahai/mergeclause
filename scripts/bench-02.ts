import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { semanticDiffFiles } from "../packages/core/src/diff/semantic.ts";
import { generateAll } from "../torture-tests/generate.ts";

const root = join(process.cwd(), "torture-tests/out/bench-fixtures");
await mkdir(root, { recursive: true });
await generateAll(root);
const left = join(root, "02-sneaky-pdf-return/msa.docx");
const right = join(root, "02-sneaky-pdf-return/return.pdf");
await semanticDiffFiles(left, right, true);
const samplesMs: number[] = [];
for (let sample = 0; sample < 5; sample += 1) {
  const start = performance.now();
  await semanticDiffFiles(left, right, true);
  samplesMs.push(performance.now() - start);
}
const ordered = [...samplesMs].sort((a, b) => a - b);
const result = {
  case: "02-sneaky-pdf-return",
  samplesMs,
  medianMs: ordered[2] ?? ordered[0] ?? 0,
  node: process.version,
};
const destination = join(process.cwd(), "torture-tests/out/bench-02.json");
await writeFile(destination, `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
