import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildDocx, type DocxParagraphInput } from "../packages/core/src/ooxml/build-docx.ts";
import { semanticDiff } from "../packages/core/src/diff/semantic.ts";
import { mergeDocuments } from "../packages/core/src/merge/three-way.ts";
import { parseDocxBuffer } from "../packages/core/src/parsers/docx-parser.ts";

const PAGES = [50, 300, 1000];
const EDITS = [10, 500, 5000];
const WORDS = ["The", "vendor", "shall", "deliver", "the", "report", "within", "thirty", "days", "after", "notice."];

if (process.argv[2] === "cell") {
  const pages = Number(process.argv[3]);
  const edits = Number(process.argv[4]);
  const op = process.argv[5];
  const built = await buildContract(pages, edits);
  const rssBefore = process.memoryUsage().rss;
  let peak = rssBefore;
  const timer = setInterval(() => {
    const rss = process.memoryUsage().rss;
    if (rss > peak) peak = rss;
  }, 5);
  const started = performance.now();
  if (op === "merge") {
    await mergeDocuments({
      base: built.base,
      left: built.left,
      right: built.right,
      leftAuthor: "Left Counsel",
      rightAuthor: "Right Counsel",
      date: "2026-06-01T00:00:00Z",
    });
  } else if (op === "diff") {
    semanticDiff(built.base.ast, built.left.ast, { leftLabel: "base", rightLabel: "left" });
  } else {
    throw new Error(`unknown op ${op ?? ""}`);
  }
  const ms = performance.now() - started;
  clearInterval(timer);
  const rssAfter = process.memoryUsage().rss;
  peak = Math.max(peak, rssAfter);
  process.stdout.write(`${JSON.stringify({ pages, edits, op, ms: Number(ms.toFixed(1)), peakRss: peak, rssBefore })}\n`);
} else {
  await mkdir(join(process.cwd(), "stress-out"), { recursive: true });
  const rows: unknown[] = [];
  for (const pages of PAGES) {
    for (const edits of EDITS) {
      for (const op of ["merge", "diff"]) {
        const child = spawnSync("pnpm", ["exec", "tsx", "scripts/perf-contracts.ts", "cell", String(pages), String(edits), op], {
          cwd: process.cwd(),
          encoding: "utf8",
          env: process.env,
          maxBuffer: 32 * 1024 * 1024,
        });
        if (child.status !== 0) {
          console.error(child.stderr);
          throw new Error(`perf cell ${pages}/${edits}/${op} failed`);
        }
        const line = child.stdout.trim().split("\n").at(-1) ?? "{}";
        const row = JSON.parse(line) as { ms: number; peakRss: number };
        rows.push(row);
        console.log(`${op}\t${pages} pages\t${edits} edits\t${row.ms.toFixed(1)} ms\tpeak RSS ${(row.peakRss / 1024 / 1024).toFixed(1)} MB`);
      }
    }
  }
  await writeFile(join(process.cwd(), "stress-out/perf.json"), `${JSON.stringify(rows, null, 2)}\n`);
}

async function buildContract(pages: number, edits: number): Promise<{
  base: Awaited<ReturnType<typeof parseDocxBuffer>>;
  left: Awaited<ReturnType<typeof parseDocxBuffer>>;
  right: Awaited<ReturnType<typeof parseDocxBuffer>>;
}> {
  const paragraphs: DocxParagraphInput[] = [];
  let id = 1;
  for (let page = 0; page < pages; page += 1) {
    for (let paragraph = 0; paragraph < 4; paragraph += 1) {
      const words = Array.from({ length: 100 }, (_, index) => WORDS[(page + paragraph + index) % WORDS.length]).join(" ");
      paragraphs.push({
        paraId: id.toString(16).toUpperCase().padStart(8, "0"),
        text: `${page + 1}.${paragraph + 1} ${words}`,
      });
      id += 1;
    }
  }
  const left = paragraphs.map((paragraph, index) =>
    index < edits ? { ...paragraph, text: paragraph.text.replace("thirty", "fifteen") } : paragraph,
  );
  const right = paragraphs.map((paragraph, index) =>
    index % 2 === 1 && index < edits * 2 ? { ...paragraph, text: paragraph.text.replace("vendor", "supplier") } : paragraph,
  );
  const [base, leftDoc, rightDoc] = await Promise.all([
    parseDocxBuffer(await buildDocx({ paragraphs })),
    parseDocxBuffer(await buildDocx({ paragraphs: left })),
    parseDocxBuffer(await buildDocx({ paragraphs: right })),
  ]);
  return { base, left: leftDoc, right: rightDoc };
}
