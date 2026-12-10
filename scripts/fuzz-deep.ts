import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDocx, numPr, type DocxCommentInput, type DocxParagraphInput } from "../packages/core/src/ooxml/build-docx.ts";
import { jaccard, shingles } from "../packages/core/src/diff/align.ts";
import { canonicalCompareText } from "../packages/core/src/ast/text.ts";
import { mergeDocuments, type MergeResult } from "../packages/core/src/merge/three-way.ts";
import { traceClauses, transformXml } from "../packages/core/src/merge/revisions.ts";
import { DocxFile } from "../packages/core/src/ooxml/docx-file.ts";
import { auditPackageReferences } from "../packages/core/src/ooxml/package-refs.ts";
import { parseDocxBuffer, type ParsedDocx } from "../packages/core/src/parsers/docx-parser.ts";
import { extractParagraphPlainText, sliceParagraphs } from "../packages/core/src/ooxml/paragraphs.ts";
import { collectRevisionIds } from "../packages/core/src/ooxml/revision-ids.ts";

const DATE = "2026-01-15T00:00:00Z";
const WORDS = ["alpha", "beta", "fee", "term", "party", "notice", "vendor", "shall", "deliver", "within", "thirty", "days", "report", "counsel"];
const SEEDS = (process.env.FUZZ_SEEDS ?? "20261215,20261216,20261217,20261218").split(",").map((seed) => Number(seed));
const RUNS_PER_SEED = Number(process.env.FUZZ_RUNS ?? "500");
const LO_SAMPLES = 200;
const OUT = join(process.cwd(), "stress-out/fuzz-deep");

interface Para {
  id: string;
  text: string;
  list: boolean;
}

interface Sample {
  seed: number;
  index: number;
  base: Para[];
  left: Para[];
  right: Para[];
}

interface Failure {
  seed: number;
  index: number;
  reason: string;
  sample: Sample;
}

function mulberry(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexId(n: number): string {
  return n.toString(16).toUpperCase().padStart(8, "0");
}

function sentence(rand: () => number): string {
  const count = 4 + Math.floor(rand() * 5);
  const words: string[] = [];
  for (let index = 0; index < count; index += 1) words.push(WORDS[Math.floor(rand() * WORDS.length)] ?? "fee");
  let text = `${words.join(" ")}.`;
  if (rand() < 0.35) {
    const more: string[] = [];
    for (let index = 0; index < 4; index += 1) more.push(WORDS[Math.floor(rand() * WORDS.length)] ?? "term");
    text += ` ${more.join(" ")}.`;
  }
  if (rand() < 0.15) text = `${1 + Math.floor(rand() * 9)}. ${text}`;
  return text;
}

function apply(base: Para[], rand: () => number, nextId: { n: number }): Para[] {
  const next = base.map((para) => ({ ...para }));
  const edits = Math.floor(rand() * 4);
  for (let edit = 0; edit < edits; edit += 1) {
    if (next.length === 0) break;
    const index = Math.floor(rand() * next.length);
    const current = next[index];
    if (!current) continue;
    const kind = Math.floor(rand() * 5);
    if (kind === 0 && next.length > 1) {
      next.splice(index, 1);
      continue;
    }
    if (kind === 1) {
      nextId.n += 1;
      next.splice(index, 0, { id: hexId(nextId.n), text: sentence(rand), list: rand() < 0.2 });
      continue;
    }
    if (kind === 2) {
      current.text = sentence(rand);
      continue;
    }
    const word = WORDS[Math.floor(rand() * WORDS.length)] ?? "added";
    if (kind === 3) {
      const parts = current.text.split(" ");
      const at = Math.floor(rand() * parts.length);
      parts[at] = word;
      current.text = parts.join(" ");
      continue;
    }
    current.text = current.text.replace(/\.$/, ` ${word}.`);
  }
  return next;
}

function sampleOf(seed: number, index: number): Sample {
  const rand = mulberry((seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0);
  const nextId = { n: 100 };
  const count = 2 + Math.floor(rand() * 5);
  const base: Para[] = [];
  for (let paragraph = 0; paragraph < count; paragraph += 1) {
    nextId.n += 1;
    base.push({ id: hexId(nextId.n), text: sentence(rand), list: rand() < 0.25 });
  }
  return { seed, index, base, left: apply(base, rand, nextId), right: apply(base, rand, nextId) };
}

async function build(paras: readonly Para[], comments: DocxCommentInput[]): Promise<ParsedDocx> {
  const paragraphs: DocxParagraphInput[] = paras.map((para) => ({
    paraId: para.id,
    text: para.text,
    ...(para.list ? { pPrXml: numPr(0) } : {}),
    ...(para.id === paras[0]?.id && comments.length > 0 ? { commentIds: [comments[0]!.id] } : {}),
  }));
  return parseDocxBuffer(await buildDocx({ paragraphs, comments, numbering: paras.some((para) => para.list) }));
}

function accepted(xml: string): string {
  return sliceParagraphs(transformXml(xml, "accept"))
    .map((paragraph) => extractParagraphPlainText(paragraph.xml).accepted)
    .filter((text) => text.length > 0)
    .join("\n");
}

function rejected(xml: string): string {
  return sliceParagraphs(transformXml(xml, "reject"))
    .map((paragraph) => extractParagraphPlainText(paragraph.xml).accepted)
    .filter((text) => text.length > 0)
    .join("\n");
}

function splitSentences(text: string): string[] {
  if (text.length === 0) return [];
  const sentences: string[] = [];
  let start = 0;
  const boundary = /[。！？]|[.!?](?=\s+\p{Lu})/gu;
  for (const match of text.matchAll(boundary)) {
    const at = match.index ?? 0;
    let end = at + match[0].length;
    while (end < text.length && /\s/u.test(text[end] ?? "")) end += 1;
    if (end <= start) continue;
    sentences.push(text.slice(start, end));
    start = end;
  }
  if (start < text.length) sentences.push(text.slice(start));
  else if (sentences.length === 0) sentences.push(text);
  return sentences;
}

function expected(base: readonly Para[], left: readonly Para[], right: readonly Para[]): string {
  const baseIds = new Set(base.map((para) => para.id));
  const leftMap = new Map(left.map((para) => [para.id, para]));
  const rightMap = new Map(right.map((para) => [para.id, para]));
  const lines: string[] = [];
  const inserts = (side: readonly Para[], anchor: string | null): Para[] => {
    const found: Para[] = [];
    let last: string | null = null;
    for (const para of side) {
      if (baseIds.has(para.id)) {
        last = para.id;
        continue;
      }
      if (last === anchor) found.push(para);
    }
    return found;
  };
  const emit = (anchor: string | null): void => {
    const ls = inserts(left, anchor);
    const rs = inserts(right, anchor);
    if (ls.length === 0 && rs.length === 0) return;
    if (ls.length === 0) {
      for (const para of rs) lines.push(para.text);
      return;
    }
    if (rs.length === 0) {
      for (const para of ls) lines.push(para.text);
      return;
    }
    if (ls.length === rs.length && ls.every((para, index) => canonicalCompareText(para.text) === canonicalCompareText(rs[index]?.text ?? ""))) {
      for (const para of ls) lines.push(para.text);
      return;
    }
    const usedRight = new Set<number>();
    const plans: string[] = [];
    const candidates: Array<{ leftIndex: number; rightIndex: number; score: number; key: string }> = [];
    ls.forEach((leftPara, leftIndex) => {
      const leftKey = canonicalCompareText(leftPara.text);
      rs.forEach((rightPara, rightIndex) => {
        const rightKey = canonicalCompareText(rightPara.text);
        const score = leftKey === rightKey ? 1 : jaccard(shingles(leftKey), shingles(rightKey));
        if (score < 0.42) return;
        const key = leftKey < rightKey ? `${leftKey}\n${rightKey}` : `${rightKey}\n${leftKey}`;
        candidates.push({ leftIndex, rightIndex, score, key });
      });
    });
    candidates.sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const usedLeft = new Set<number>();
    for (const candidate of candidates) {
      if (usedLeft.has(candidate.leftIndex) || usedRight.has(candidate.rightIndex)) continue;
      usedLeft.add(candidate.leftIndex);
      usedRight.add(candidate.rightIndex);
      const leftPara = ls[candidate.leftIndex];
      const rightPara = rs[candidate.rightIndex];
      if (!leftPara || !rightPara) continue;
      if (canonicalCompareText(leftPara.text) === canonicalCompareText(rightPara.text)) plans.push(leftPara.text);
    }
    ls.forEach((para, index) => {
      if (!usedLeft.has(index)) plans.push(para.text);
    });
    rs.forEach((para, index) => {
      if (!usedRight.has(index)) plans.push(para.text);
    });
    plans.sort((a, b) => (canonicalCompareText(a) < canonicalCompareText(b) ? -1 : canonicalCompareText(a) > canonicalCompareText(b) ? 1 : 0));
    lines.push(...plans.filter((text) => text.length > 0));
  };
  emit(null);
  for (const para of base) {
    const leftPara = leftMap.get(para.id);
    const rightPara = rightMap.get(para.id);
    if (!leftPara && !rightPara) {
      emit(para.id);
      continue;
    }
    if (!leftPara && rightPara?.text === para.text) {
      emit(para.id);
      continue;
    }
    if (!rightPara && leftPara?.text === para.text) {
      emit(para.id);
      continue;
    }
    if (!leftPara || !rightPara) {
      lines.push(para.text);
      emit(para.id);
      continue;
    }
    if (leftPara.text === para.text && rightPara.text === para.text) lines.push(para.text);
    else if (leftPara.text !== para.text && rightPara.text === para.text) lines.push(leftPara.text);
    else if (rightPara.text !== para.text && leftPara.text === para.text) lines.push(rightPara.text);
    else if (leftPara.text === rightPara.text) lines.push(leftPara.text);
    else {
      const baseSentences = splitSentences(para.text);
      const leftSentences = splitSentences(leftPara.text);
      const rightSentences = splitSentences(rightPara.text);
      if (baseSentences.length === leftSentences.length && baseSentences.length === rightSentences.length) {
        let text = "";
        for (let index = 0; index < baseSentences.length; index += 1) {
          const baseSentence = baseSentences[index] ?? "";
          const leftSentence = leftSentences[index] ?? "";
          const rightSentence = rightSentences[index] ?? "";
          if (leftSentence === rightSentence) text += leftSentence;
          else if (leftSentence === baseSentence) text += rightSentence;
          else if (rightSentence === baseSentence) text += leftSentence;
          else text += baseSentence;
        }
        lines.push(text);
      } else lines.push(para.text);
    }
    emit(para.id);
  }
  return lines.filter((text) => text.length > 0).join("\n");
}

async function mergePair(base: ParsedDocx, left: ParsedDocx, right: ParsedDocx): Promise<{ result: MergeResult; xml: string; out: ParsedDocx }> {
  const result = await mergeDocuments({
    base,
    left,
    right,
    leftAuthor: "Left Counsel",
    rightAuthor: "Right Counsel",
    date: DATE,
  });
  const out = await parseDocxBuffer(result.docx);
  const xml = (await out.file.text("word/document.xml")) ?? "";
  return { result, xml, out };
}

async function check(sample: Sample): Promise<{ docx: Uint8Array; note?: string }> {
  const comments: DocxCommentInput[] = [
    { id: "0", author: "Ada", date: DATE, text: "Base note.", paraId: "00A10001" },
  ];
  const [base, left, right] = await Promise.all([
    build(sample.base, comments),
    build(sample.left, comments),
    build(sample.right, comments),
  ]);
  const merged = await mergePair(base, left, right);
  const ids = collectRevisionIds(merged.xml);
  if (new Set(ids).size !== ids.length) throw new Error("duplicate revision ids");
  const baseText = sample.base.map((para) => para.text).filter((text) => text.length > 0).join("\n");
  const gotRejected = rejected(merged.xml);
  if (gotRejected !== baseText) throw new Error(`reject mismatch\n${gotRejected}\n!=\n${baseText}`);
  const want = expected(sample.base, sample.left, sample.right);
  const got = accepted(merged.xml);
  if (got !== want) throw new Error(`accept mismatch\n${got}\n!=\n${want}`);
  const issues = traceClauses(base.ast.clauses, left.ast.clauses, right.ast.clauses, merged.out.ast.clauses);
  if (issues.length > 0) throw new Error(`trace ${issues.map((issue) => issue.reason).join("; ")}`);
  const references = await auditPackageReferences(await DocxFile.fromBuffer(merged.result.docx), [base.file, left.file, right.file]);
  if (references.length > 0) throw new Error(`references ${references.join("; ")}`);
  const ada = merged.out.ast.comments.filter((comment) => comment.author === "Ada");
  if (ada.length !== 1) throw new Error(`comment count ${ada.length}`);
  const once = transformXml(merged.xml, "reject");
  const twice = transformXml(once, "reject");
  if (once !== twice) throw new Error("reject is not idempotent");
  const byLeft = transformXml(transformXml(merged.xml, "accept", "Left Counsel"), "accept", "Right Counsel");
  const all = transformXml(merged.xml, "accept");
  if (accepted(byLeft) !== accepted(all)) throw new Error("accept by author does not compose");
  const swapped = await mergePair(base, right, left);
  if (accepted(swapped.xml) !== got) throw new Error(`asymmetric accept\n${accepted(swapped.xml)}\n!=\n${got}`);
  const conflictKey = (result: MergeResult): string =>
    result.conflicts
      .map((conflict) => [conflict.leftText, conflict.rightText].sort().join("|"))
      .sort()
      .join("\n");
  if (conflictKey(swapped.result) !== conflictKey(merged.result)) throw new Error("asymmetric conflict set");
  const same = await mergePair(base, left, left);
  const leftText = sample.left.map((para) => para.text).filter((text) => text.length > 0).join("\n");
  if (accepted(same.xml) !== leftText) throw new Error("merge(base, X, X) is not the redline of X");
  const one = await mergePair(base, base, right);
  const rightText = sample.right.map((para) => para.text).filter((text) => text.length > 0).join("\n");
  if (accepted(one.xml) !== rightText) throw new Error("merge(base, base, X) is not the redline of X");
  const again = await mergePair(merged.out, merged.out, merged.out);
  if (accepted((await again.out.file.text("word/document.xml")) ?? "") !== got) throw new Error("remerge changed accepted text");
  if (again.result.conflicts.length !== 0) throw new Error("remerge created a conflict");
  return { docx: merged.result.docx };
}

async function shrinkAsync(sample: Sample): Promise<Sample> {
  let current = sample;
  const fails = async (next: Sample): Promise<boolean> => {
    try {
      await check(next);
      return false;
    } catch {
      return true;
    }
  };
  for (let guard = 0; guard < 12 && current.base.length > 1; guard += 1) {
    const shorter: Sample = {
      ...current,
      base: current.base.slice(0, Math.max(1, current.base.length - 1)),
      left: current.left.filter((para) => current.base.slice(0, Math.max(1, current.base.length - 1)).some((item) => item.id === para.id) || !sample.base.some((item) => item.id === para.id)).slice(0, 4),
      right: current.right.filter((para) => current.base.slice(0, Math.max(1, current.base.length - 1)).some((item) => item.id === para.id) || !sample.base.some((item) => item.id === para.id)).slice(0, 4),
    };
    if (await fails(shorter)) current = shorter;
    else break;
  }
  return current;
}

async function validateBatch(files: readonly string[]): Promise<string[]> {
  if (files.length === 0) return [];
  const dotnet = process.env.DOTNET_ROOT ? join(process.env.DOTNET_ROOT, "dotnet") : "dotnet";
  const project = join(process.cwd(), "tools/ooxml-validate");
  execFileSync(dotnet, ["build", project, "-c", "Release", "--nologo", "-v", "q"], { stdio: "ignore" });
  const dll = join(project, "bin/Release/net8.0/OoxmlValidate.dll");
  const bad: string[] = [];
  for (let index = 0; index < files.length; index += 80) {
    const chunk = files.slice(index, index + 80);
    const log = execFileSync(dotnet, [dll, ...chunk], { encoding: "utf8" });
    for (const file of chunk) {
      if (!log.includes(`OK ${file}`)) bad.push(file);
    }
  }
  return bad;
}

async function libreOffice(files: readonly string[]): Promise<string[]> {
  const bad: string[] = [];
  for (let index = 0; index < files.length; index += 20) {
    const chunk = files.slice(index, index + 20);
    const outDir = await mkdtemp(join(tmpdir(), "mc-fuzz-lo-"));
    const profile = await mkdtemp(join(tmpdir(), "mc-fuzz-profile-"));
    try {
      execFileSync(
        "soffice",
        ["--headless", "--norestore", "--nolockcheck", "--nologo", `-env:UserInstallation=file://${profile}`, "--convert-to", "docx", "--outdir", outDir, ...chunk],
        { stdio: "pipe", timeout: 180_000 },
      );
      for (const file of chunk) {
        const converted = join(outDir, file.slice(file.lastIndexOf("/") + 1));
        try {
          await parseDocxBuffer(new Uint8Array(await readFile(converted)));
        } catch {
          bad.push(file);
        }
      }
    } catch {
      bad.push(...chunk);
    } finally {
      await rm(outDir, { recursive: true, force: true });
      await rm(profile, { recursive: true, force: true });
    }
  }
  return bad;
}

async function main(): Promise<void> {
  await rm(OUT, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  const failures: Failure[] = [];
  const outputs: string[] = [];
  let ran = 0;
  const started = Date.now();
  for (const seed of SEEDS) {
    for (let index = 0; index < RUNS_PER_SEED; index += 1) {
      const sample = sampleOf(seed, index);
      ran += 1;
      try {
        const result = await check(sample);
        const path = join(OUT, `s${seed}-${index}.docx`);
        await writeFile(path, result.docx);
        outputs.push(path);
      } catch (error) {
        const reason = error instanceof Error ? error.message.split("\n")[0] ?? "error" : String(error);
        failures.push({ seed, index, reason, sample });
        if (failures.length <= 8) console.error(`FAIL seed ${seed} #${index}: ${reason}`);
      }
    }
    console.log(`seed ${seed} done, failures ${failures.length}, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
  const shrunk: Failure[] = [];
  for (const failure of failures.slice(0, 12)) {
    const minimal = await shrinkAsync(failure.sample);
    shrunk.push({ ...failure, sample: minimal });
    const dir = join(process.cwd(), "packages/core/test/fixtures/fuzz");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `seed-${failure.seed}-${failure.index}.json`), `${JSON.stringify(minimal, null, 2)}\n`);
  }
  const invalid = process.env.FUZZ_SKIP_IO === "1" ? [] : await validateBatch(outputs);
  const loFiles = process.env.FUZZ_SKIP_IO === "1" ? [] : outputs.slice(0, LO_SAMPLES);
  const loBad = await libreOffice(loFiles);
  const report = {
    scenarios: ran,
    seeds: SEEDS,
    runsPerSeed: RUNS_PER_SEED,
    failures: failures.length,
    failureReasons: countReasons(failures),
    shrunk: shrunk.length,
    validated: Math.min(outputs.length, ran),
    validatorFailures: invalid.length,
    libreOfficeSamples: loFiles.length,
    libreOfficeFailures: loBad.length,
    seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
  };
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  if (failures.length > 0 || invalid.length > 0 || loBad.length > 0) process.exitCode = 1;
}

function countReasons(failures: readonly Failure[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const failure of failures) {
    const key = failure.reason.slice(0, 80);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

void main();
