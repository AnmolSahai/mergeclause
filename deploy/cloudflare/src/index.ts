import * as pdfjsWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { MergeclauseError, formatSemanticDiff, formatViolations } from "../../../packages/core/src/index.js";
import { bearerMatches, configuredToken } from "./auth.js";
import { bytesToBase64, paidCpuEnabled } from "./bytes.js";
import { diffUploads, fileField, lintUpload, mergeUploads, textField } from "./documents.js";
import { handleHosted, readHosted } from "./hosted/dispatch.js";
import { handleMcp } from "./mcp.js";

// pdf.js dynamic-imports workerSrc as a file URL. workerd cannot load that URL.
// It uses this global instead when the module is already evaluated.
const pdfWorkerGlobal = globalThis as { pdfjsWorker?: { WorkerMessageHandler: unknown } };
pdfWorkerGlobal.pdfjsWorker = pdfjsWorker;

const MAX_BODY = 32 * 1024 * 1024;

function json(body: unknown, status = 200, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { status, headers });
}

function routeError(error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error);
  const status = error instanceof MergeclauseError ? 400 : 500;
  console.error(JSON.stringify({ message: "request failed", error: message, status }));
  return json({ error: message }, status);
}

async function rulesText(form: FormData): Promise<string> {
  const value = form.get("rules");
  if (typeof value === "string") return value;
  if (value instanceof File) return value.text();
  throw new MergeclauseError("expected rules yaml", 3, "usage");
}

async function handleDiff(request: Request, paidCpu: boolean): Promise<Response> {
  const form = await request.formData();
  const left = await fileField(form, "left");
  const right = await fileField(form, "right");
  const diff = await diffUploads(left, right, textField(form, "semantic") !== "false", paidCpu);
  return json({ text: `${formatSemanticDiff(diff)}\n`, diff });
}

async function handleMerge(request: Request, paidCpu: boolean): Promise<Response> {
  const form = await request.formData();
  const base = await fileField(form, "base");
  const left = await fileField(form, "left");
  const right = await fileField(form, "right");
  const leftAuthor = textField(form, "leftAuthor");
  const rightAuthor = textField(form, "rightAuthor");
  const date = textField(form, "date");
  const result = await mergeUploads(base, left, right, {
    ...(leftAuthor ? { leftAuthor } : {}),
    ...(rightAuthor ? { rightAuthor } : {}),
    ...(date ? { date } : {}),
    paidCpu,
  });
  return json({
    docxBase64: bytesToBase64(result.docx),
    conflicts: result.conflicts,
    untouchedParaIds: result.untouchedParaIds,
    revisionIds: result.revisionIds,
    revisionIdsMonotonic: result.revisionIdsMonotonic,
    commentIds: result.commentIds,
  });
}

async function handleLint(request: Request, paidCpu: boolean): Promise<Response> {
  const form = await request.formData();
  const file = await fileField(form, "file");
  const violations = await lintUpload(file, await rulesText(form), paidCpu);
  return json({
    status: violations.length === 0 ? "pass" : "violation",
    exitCode: violations.length === 0 ? 0 : 1,
    text: `${formatViolations(violations)}\n`,
    violations,
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    console.log(JSON.stringify({ message: "request", method: request.method, path: url.pathname }));
    const hosted = readHosted(env);
    if (hosted) return handleHosted(request, hosted, ctx);
    try {
      if (request.method === "GET" && url.pathname === "/health") return json({ ok: true });
      const length = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(length) && length > MAX_BODY) return json({ error: "body too large" }, 413);
      if (!bearerMatches(request.headers.get("authorization"), configuredToken(env.MERGECLAUSE_TOKEN))) {
        return json({ error: "unauthorized" }, 401, { "www-authenticate": "Bearer" });
      }
      const paidCpu = paidCpuEnabled(env);
      if (request.method === "POST" && url.pathname === "/diff") return await handleDiff(request, paidCpu);
      if (request.method === "POST" && url.pathname === "/merge") return await handleMerge(request, paidCpu);
      if (request.method === "POST" && url.pathname === "/lint") return await handleLint(request, paidCpu);
      if (url.pathname === "/mcp") return await handleMcp(request, { paidCpu });
      return json({ error: "not found" }, 404);
    } catch (error) {
      return routeError(error);
    }
  },
} satisfies ExportedHandler<Env>;
