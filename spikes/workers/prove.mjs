import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { parseDocx, mergeDocuments, semanticDiffFiles } from "../../packages/core/dist/index.js";

const require = createRequire(fileURLToPath(import.meta.url));
const JSZip = require("../../packages/core/node_modules/jszip/lib/index.js");

const exec = promisify(execFile);
const spikeDir = dirname(fileURLToPath(import.meta.url));
const repo = join(spikeDir, "../..");
const baseUrl = process.env.PROVE_URL ?? "http://127.0.0.1:8787";
const date = "2026-01-15T00:00:00.000Z";
const samples = 3;

async function nodeMedian(fn) {
  await fn();
  const samplesMs = [];
  for (let index = 0; index < samples; index += 1) {
    const started = performance.now();
    await fn();
    samplesMs.push(performance.now() - started);
  }
  return { samples: samplesMs, median: median(samplesMs) };
}

async function xmlParts(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const parts = {};
  const names = Object.keys(zip.files).filter((name) => !zip.files[name].dir).sort();
  for (const name of names) {
    const text = await zip.files[name].async("string");
    parts[name] = text.replace(/date(?:Utc)?="[^"]*"/g, 'date=""');
  }
  return parts;
}

async function compareDocx(workerBytes, cliBytes) {
  const byteIdentical = bytesEqual(workerBytes, cliBytes);
  const workerParts = await xmlParts(workerBytes);
  const cliParts = await xmlParts(cliBytes);
  const names = [...new Set([...Object.keys(workerParts), ...Object.keys(cliParts)])].sort();
  const differing = [];
  for (const name of names) {
    if (workerParts[name] !== cliParts[name]) differing.push(name);
  }
  return {
    byteIdentical,
    workerBytes: workerBytes.byteLength,
    cliBytes: cliBytes.byteLength,
    normalizedXmlEqual: differing.length === 0,
    differingPartsAfterStrippingWDate: differing,
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

async function fileBlob(path, name) {
  const bytes = await readFile(join(repo, path));
  return new File([bytes], name);
}

async function post(pathname, form) {
  const started = performance.now();
  const response = await fetch(`${baseUrl}${pathname}`, { method: "POST", body: form, signal: AbortSignal.timeout(60_000) });
  const clientWallMs = performance.now() - started;
  const body = await response.json();
  return { status: response.status, body, clientWallMs };
}

async function diffForm(leftPath, rightPath) {
  const form = new FormData();
  form.append("left", await fileBlob(leftPath, leftPath.split("/").pop()));
  form.append("right", await fileBlob(rightPath, rightPath.split("/").pop()));
  form.append("leftLabel", leftPath);
  form.append("rightLabel", rightPath);
  form.append("semantic", "true");
  return form;
}

async function mergeForm(basePath, leftPath, rightPath, leftAuthor, rightAuthor) {
  const form = new FormData();
  form.append("base", await fileBlob(basePath, "base.docx"));
  form.append("left", await fileBlob(leftPath, "left.docx"));
  form.append("right", await fileBlob(rightPath, "right.docx"));
  form.append("leftAuthor", leftAuthor);
  form.append("rightAuthor", rightAuthor);
  form.append("date", date);
  return form;
}

async function cliDiff(leftPath, rightPath) {
  const { stdout } = await exec(process.execPath, [join(repo, "packages/cli/dist/index.js"), "diff", leftPath, rightPath], {
    cwd: repo,
  });
  return stdout;
}

async function engineMerge(basePath, leftPath, rightPath, leftAuthor, rightAuthor) {
  const result = await mergeDocuments({
    base: await parseDocx(join(repo, basePath)),
    left: await parseDocx(join(repo, leftPath)),
    right: await parseDocx(join(repo, rightPath)),
    leftAuthor,
    rightAuthor,
    date,
  });
  return result;
}

function bytesEqual(left, right) {
  if (left.byteLength !== right.byteLength) return false;
  const a = left instanceof Uint8Array ? left : new Uint8Array(left);
  const b = right instanceof Uint8Array ? right : new Uint8Array(right);
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

async function sampleOp(run) {
  const warmup = await run();
  const rows = [];
  for (let index = 0; index < samples; index += 1) rows.push(await run());
  return { warmup, rows };
}

function summarize(rows, pick) {
  const values = rows.map(pick);
  return { samples: values, median: median(values) };
}

async function waitForHealth(child) {
  const deadline = Date.now() + 60_000;
  let log = "";
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`wrangler exited ${child.exitCode} before /health\n${log}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // server still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("timed out waiting for wrangler dev /health");
}

function startWrangler() {
  const bin = process.env.WRANGLER ?? "/tmp/mc-wrangler/node_modules/.bin/wrangler";
  const child = spawn(
    bin,
    [
      "dev",
      "--local",
      "--port",
      "8787",
      "--ip",
      "127.0.0.1",
      "--inspector-port",
      "0",
      "--show-interactive-dev-session",
      "false",
      "--persist-to",
      "/tmp/mc-wrangler-state",
    ],
    { cwd: spikeDir, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let log = "";
  child.stdout.on("data", (chunk) => {
    log += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    log += chunk.toString();
  });
  child.log = () => log;
  return child;
}

async function bundleSize() {
  const bin = process.env.WRANGLER ?? "/tmp/mc-wrangler/node_modules/.bin/wrangler";
  const outdir = join(spikeDir, ".wrangler/dry-run");
  await mkdir(outdir, { recursive: true });
  let stdout = "";
  let stderr = "";
  try {
    const result = await exec(bin, ["deploy", "--dry-run", "--outdir", outdir, "--keep-vars"], {
      cwd: spikeDir,
      env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
    });
    stdout = result.stdout;
    stderr = result.stderr;
  } catch (error) {
    stdout = error.stdout ?? "";
    stderr = error.stderr ?? "";
    const combined = `${stdout}\n${stderr}`;
    if (!/Total Upload|gzip/i.test(combined)) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), stdout, stderr };
    }
  }
  const combined = `${stdout}\n${stderr}`;
  const upload = combined.match(/Total Upload:\s*([0-9.]+)\s*([KMG]?i?B)\s*\/\s*gzip:\s*([0-9.]+)\s*([KMG]?i?B)/i);
  return { ok: true, stdout: combined, upload: upload ? { raw: `${upload[1]} ${upload[2]}`, gzip: `${upload[3]} ${upload[4]}` } : null };
}

async function main() {
  await exec("pnpm", ["exec", "tsx", "torture-tests/generate.ts"], { cwd: repo });
  let child = null;
  let alreadyUp = false;
  try {
    const health = await fetch(`${baseUrl}/health`);
    alreadyUp = health.ok;
  } catch {
    alreadyUp = false;
  }
  if (!alreadyUp) {
    child = startWrangler();
    try {
      await waitForHealth(child);
    } catch (error) {
      process.stderr.write(`${child.log()}\n`);
      throw error;
    }
  }

  const runtime = await (await fetch(`${baseUrl}/runtime`)).json();
  const case02Left = "torture-tests/fixtures/02-sneaky-pdf-return/msa.docx";
  const case02Right = "torture-tests/fixtures/02-sneaky-pdf-return/return.pdf";
  const case09 = "torture-tests/09-real-world-msa";

  const cli02 = await cliDiff(case02Left, case02Right);
  const node02 = await semanticDiffFiles(join(repo, case02Left), join(repo, case02Right), true);
  const pdf = await sampleOp(async () => post("/diff", await diffForm(case02Left, case02Right)));

  const cli09 = await cliDiff(`${case09}/base.docx`, `${case09}/left.docx`);
  const diff09 = await sampleOp(async () => post("/diff", await diffForm(`${case09}/base.docx`, `${case09}/left.docx`)));

  const engine09 = await engineMerge(`${case09}/base.docx`, `${case09}/left.docx`, `${case09}/right.docx`, "Tax Counsel", "Privacy Counsel");
  const merge09 = await sampleOp(async () =>
    post("/merge", await mergeForm(`${case09}/base.docx`, `${case09}/left.docx`, `${case09}/right.docx`, "Tax Counsel", "Privacy Counsel")),
  );

  function diffReport(label, cliText, rows) {
    const first = rows[0];
    const text = first.body.text ?? "";
    return {
      label,
      status: first.status,
      error: first.body.error ?? null,
      byteIdenticalToCliStdout: first.status === 200 && text === cliText,
      cliStdoutBytes: Buffer.byteLength(cliText),
      workerTextBytes: typeof text === "string" ? Buffer.byteLength(text) : null,
      wallMs: summarize(rows, (row) => row.body.metrics?.wallMs ?? null),
      clientWallMs: summarize(rows, (row) => row.clientWallMs),
      cpuUserMicros: summarize(rows, (row) => row.body.metrics?.cpuUserMicros ?? null),
      cpuSystemMicros: summarize(rows, (row) => row.body.metrics?.cpuSystemMicros ?? null),
      heapUsedAfter: summarize(rows, (row) => row.body.metrics?.heapUsedAfter ?? null),
      rssAfter: summarize(rows, (row) => row.body.metrics?.rssAfter ?? null),
    };
  }

  const mergeRows = merge09.rows;
  const mergeFirst = mergeRows[0];
  let mergeBytes = null;
  let byteIdenticalToEngine = false;
  if (mergeFirst.status === 200 && typeof mergeFirst.body.docxBase64 === "string") {
    mergeBytes = Buffer.from(mergeFirst.body.docxBase64, "base64");
    byteIdenticalToEngine = bytesEqual(mergeBytes, engine09.docx);
  }
  const conflictsEqual =
    mergeFirst.status === 200 && JSON.stringify(mergeFirst.body.conflicts) === JSON.stringify(engine09.conflicts);

  const cliMergeOut = join(repo, "torture-tests/out/spike-09.docx");
  await mkdir(join(repo, "torture-tests/out"), { recursive: true });
  await exec(
    process.execPath,
    [
      join(repo, "packages/cli/dist/index.js"),
      "merge",
      "--base",
      `${case09}/base.docx`,
      "--left",
      `${case09}/left.docx`,
      "--right",
      `${case09}/right.docx`,
      "--out",
      "torture-tests/out/spike-09.docx",
      "--conflicts",
      "torture-tests/out/spike-09.conflicts.json",
      "--left-author",
      "Tax Counsel",
      "--right-author",
      "Privacy Counsel",
    ],
    { cwd: repo },
  ).catch((error) => {
    const status = typeof error.status === "number" ? error.status : error.code;
    if (status !== 2) throw error;
  });
  const cliMergeBytes = await readFile(cliMergeOut);
  const cliMergeCompare = mergeBytes
    ? await compareDocx(mergeBytes, cliMergeBytes)
    : { byteIdentical: false, normalizedXmlEqual: false };

  const nodeTimings = {
    case02DiffWallMs: await nodeMedian(async () => {
      await semanticDiffFiles(join(repo, case02Left), join(repo, case02Right), true);
    }),
    case09DiffWallMs: await nodeMedian(async () => {
      await semanticDiffFiles(join(repo, `${case09}/base.docx`), join(repo, `${case09}/left.docx`), true);
    }),
    case09MergeWallMs: await nodeMedian(async () => {
      await engineMerge(`${case09}/base.docx`, `${case09}/left.docx`, `${case09}/right.docx`, "Tax Counsel", "Privacy Counsel");
    }),
  };

  const size = await bundleSize();
  let exactBundle = null;
  try {
    const bundled = await readFile(join(spikeDir, ".wrangler/dry-run/index.js"));
    exactBundle = { uncompressedBytes: bundled.byteLength, gzipBytes: gzipSync(bundled).byteLength };
  } catch (error) {
    exactBundle = { error: error instanceof Error ? error.message : String(error) };
  }
  const report = {
    measuredAt: new Date().toISOString(),
    node: process.version,
    wrangler: "4.172.1",
    runtime,
    nodeSemanticDiffCase02Changes: node02.changes.length,
    case02PdfDiff: diffReport("case 02 docx vs pdf", cli02, pdf.rows),
    case09DocxDiff: diffReport("case 09 base vs left", cli09, diff09.rows),
    case09Merge: {
      status: mergeFirst.status,
      error: mergeFirst.body.error ?? null,
      byteIdenticalToNodeMergeDocuments: byteIdenticalToEngine,
      cliMerge: cliMergeCompare,
      conflictsJsonEqual: conflictsEqual,
      workerBytes: mergeBytes ? mergeBytes.byteLength : null,
      engineBytes: engine09.docx.byteLength,
      conflictCount: mergeFirst.body.conflicts?.length ?? null,
      wallMs: summarize(mergeRows, (row) => row.body.metrics?.wallMs ?? null),
      clientWallMs: summarize(mergeRows, (row) => row.clientWallMs),
      cpuUserMicros: summarize(mergeRows, (row) => row.body.metrics?.cpuUserMicros ?? null),
      cpuSystemMicros: summarize(mergeRows, (row) => row.body.metrics?.cpuSystemMicros ?? null),
      heapUsedAfter: summarize(mergeRows, (row) => row.body.metrics?.heapUsedAfter ?? null),
      rssAfter: summarize(mergeRows, (row) => row.body.metrics?.rssAfter ?? null),
    },
    nodeWallMs: nodeTimings,
    bundle: { ...size, exact: exactBundle },
    notes: [
      "wallMs is performance.now() inside the Worker around the engine call.",
      "cpuUserMicros comes from process.cpuUsage() when the runtime exposes it. Local workerd does not report billed Workers CPU time.",
      "heapUsedAfter and rssAfter are process.memoryUsage() after the call, not a peak sampler.",
      "CLI merge stamps w:date from the clock and has no date flag, so the docx comparison is against mergeDocuments with the same date the Worker received.",
    ],
  };
  await mkdir(spikeDir, { recursive: true });
  await writeFile(join(spikeDir, "RESULTS.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (child) child.kill("SIGTERM");
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exit(1);
});
