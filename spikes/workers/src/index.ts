import { performance } from "node:perf_hooks";
import * as pdfjsWorker from "../../../packages/core/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs";
import {
  formatSemanticDiff,
  mergeDocuments,
  parseDocxBuffer,
  parsePdfBytes,
  semanticDiff,
  type DocumentAst,
  type ParsedDocx,
} from "../../../packages/core/dist/index.js";

// pdf-parser points workerSrc at a file URL. workerd cannot dynamic-import that
// URL. pdf.js uses this global instead of the import when it is already set.
const pdfWorkerGlobal = globalThis as { pdfjsWorker?: { WorkerMessageHandler: unknown } };
pdfWorkerGlobal.pdfjsWorker = pdfjsWorker;

type FileKind = "docx" | "pdf" | "other";

interface Proc {
  cpuUsage?: () => { user: number; system: number };
  memoryUsage?: () => { heapUsed: number; rss: number };
  versions?: Record<string, string>;
}

interface OpMetrics {
  wallMs: number;
  cpuUserMicros: number | null;
  cpuSystemMicros: number | null;
  heapUsedBefore: number | null;
  heapUsedAfter: number | null;
  rssBefore: number | null;
  rssAfter: number | null;
}

function runtimeProcess(): Proc | undefined {
  return (globalThis as { process?: Proc }).process;
}

function sampleMemory(): { heapUsed: number | null; rss: number | null } {
  try {
    const usage = runtimeProcess()?.memoryUsage?.();
    if (!usage) return { heapUsed: null, rss: null };
    return { heapUsed: usage.heapUsed, rss: usage.rss };
  } catch {
    return { heapUsed: null, rss: null };
  }
}

function sampleCpu(): { user: number; system: number } | null {
  try {
    return runtimeProcess()?.cpuUsage?.() ?? null;
  } catch {
    return null;
  }
}

async function measure<T>(fn: () => Promise<T>): Promise<{ value: T; metrics: OpMetrics }> {
  const before = sampleMemory();
  const cpuBefore = sampleCpu();
  const started = performance.now();
  const value = await fn();
  const wallMs = performance.now() - started;
  const cpuAfter = sampleCpu();
  const after = sampleMemory();
  const cpuUserMicros = cpuBefore && cpuAfter ? cpuAfter.user - cpuBefore.user : null;
  const cpuSystemMicros = cpuBefore && cpuAfter ? cpuAfter.system - cpuBefore.system : null;
  return {
    value,
    metrics: {
      wallMs,
      cpuUserMicros,
      cpuSystemMicros,
      heapUsedBefore: before.heapUsed,
      heapUsedAfter: after.heapUsed,
      rssBefore: before.rss,
      rssAfter: after.rss,
    },
  };
}

function fileKind(name: string): FileKind {
  const lower = name.toLowerCase();
  if (lower.endsWith(".docx")) return "docx";
  if (lower.endsWith(".pdf")) return "pdf";
  return "other";
}

async function parseUpload(file: File): Promise<{ ast: DocumentAst; docx?: ParsedDocx }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = fileKind(file.name);
  switch (kind) {
    case "docx": {
      const docx = await parseDocxBuffer(bytes);
      return { ast: docx.ast, docx };
    }
    case "pdf": {
      const ast = await parsePdfBytes(bytes);
      return { ast };
    }
    case "other":
      throw new Error(`unsupported file type for ${file.name}`);
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}

function textField(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== "string") return undefined;
  if (value.length === 0) return undefined;
  return value;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function runtimeProbe(): Record<string, unknown> {
  const probed: Record<string, unknown> = {
    domMatrix: typeof DOMMatrix,
    imageData: typeof ImageData,
    path2d: typeof Path2D,
    offscreenCanvas: typeof OffscreenCanvas,
    worker: typeof Worker,
    webAssembly: typeof WebAssembly,
    messageChannel: typeof MessageChannel,
  };
  try {
    const current = runtimeProcess();
    probed.processString = current ? String(current) : null;
    probed.versions = current?.versions ?? null;
    probed.memoryUsage = current?.memoryUsage?.() ?? null;
    probed.cpuUsage = current?.cpuUsage?.() ?? null;
  } catch (error) {
    probed.processError = error instanceof Error ? error.message : String(error);
  }
  return probed;
}

async function handleDiff(request: Request): Promise<Response> {
  const form = await request.formData();
  const left = form.get("left");
  const right = form.get("right");
  if (!(left instanceof File) || !(right instanceof File)) {
    return json({ error: "expected multipart files left and right" }, 400);
  }
  const semantic = textField(form, "semantic") !== "false";
  const measured = await measure(async () => {
    const [leftDoc, rightDoc] = await Promise.all([parseUpload(left), parseUpload(right)]);
    const diff = semanticDiff(leftDoc.ast, rightDoc.ast, {
      leftLabel: textField(form, "leftLabel") ?? left.name,
      rightLabel: textField(form, "rightLabel") ?? right.name,
      semantic,
    });
    return { diff, text: `${formatSemanticDiff(diff)}\n` };
  });
  return json({ text: measured.value.text, diff: measured.value.diff, metrics: measured.metrics });
}

async function handleMerge(request: Request): Promise<Response> {
  const form = await request.formData();
  const base = form.get("base");
  const left = form.get("left");
  const right = form.get("right");
  if (!(base instanceof File) || !(left instanceof File) || !(right instanceof File)) {
    return json({ error: "expected multipart files base, left, and right" }, 400);
  }
  const measured = await measure(async () => {
    const [baseDoc, leftDoc, rightDoc] = await Promise.all([parseUpload(base), parseUpload(left), parseUpload(right)]);
    if (!baseDoc.docx || !leftDoc.docx || !rightDoc.docx) {
      throw new Error("merge requires three .docx files");
    }
    const date = textField(form, "date");
    return mergeDocuments({
      base: baseDoc.docx,
      left: leftDoc.docx,
      right: rightDoc.docx,
      leftAuthor: textField(form, "leftAuthor") ?? "Left",
      rightAuthor: textField(form, "rightAuthor") ?? "Right",
      ...(date ? { date } : {}),
    });
  });
  const docx = measured.value.docx;
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < docx.length; index += chunk) {
    binary += String.fromCharCode(...docx.subarray(index, index + chunk));
  }
  return json({
    docxBase64: btoa(binary),
    conflicts: measured.value.conflicts,
    untouchedParaIds: measured.value.untouchedParaIds,
    revisionIds: measured.value.revisionIds,
    revisionIdsMonotonic: measured.value.revisionIdsMonotonic,
    commentIds: measured.value.commentIds,
    metrics: measured.metrics,
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (request.method === "GET" && url.pathname === "/health") return json({ ok: true });
      if (request.method === "GET" && url.pathname === "/runtime") return json(runtimeProbe());
      if (request.method === "POST" && url.pathname === "/diff") return await handleDiff(request);
      if (request.method === "POST" && url.pathname === "/merge") return await handleMerge(request);
      return json({ error: "not found" }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return json({ error: message }, 500);
    }
  },
};
