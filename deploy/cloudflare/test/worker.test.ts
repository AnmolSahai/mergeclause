import { env } from "cloudflare:workers";
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index.js";
import { FREE_CPU_MAX_FILE_BYTES, assertFileCpuBudget, assertMergeCpuBudget } from "../src/bytes.js";
import oracle from "./oracle/cases.json";

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

function bytesFromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function base64OfSize(size: number): string {
  const bytes = new Uint8Array(size);
  bytes.fill(1);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function namedFile(name: string, encoded: string): File {
  return new File([bytesFromBase64(encoded)], name);
}

async function call(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (path !== "/health" && !headers.has("authorization")) headers.set("authorization", "Bearer test-token");
  const ctx = createExecutionContext();
  const request = new IncomingRequest(`https://mergeclause.example${path}`, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body,
  });
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

describe("worker", () => {
  it("answers health without a token and rejects a bad token", async () => {
    const health = await call("/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    const form = new FormData();
    form.set("left", namedFile(oracle.case02.leftName, oracle.case02.leftBase64));
    form.set("right", namedFile(oracle.case02.rightName, oracle.case02.rightBase64));
    const denied = await call("/diff", {
      method: "POST",
      body: form,
      headers: { authorization: "Bearer wrong" },
    });
    expect(denied.status).toBe(401);
  });

  it("diffs case 02 with the same text as Node", async () => {
    const form = new FormData();
    form.set("left", namedFile(oracle.case02.leftName, oracle.case02.leftBase64));
    form.set("right", namedFile(oracle.case02.rightName, oracle.case02.rightBase64));
    const response = await call("/diff", { method: "POST", body: form });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { text: string };
    expect(body.text).toBe(oracle.case02.text);
    expect(body.text).toContain("NEGATION_FLIP");
    expect(body.text).toContain("NUMERIC_MUTATION");
  });

  it("diffs and merges case 09 with the same output as Node", async () => {
    const diffForm = new FormData();
    diffForm.set("left", namedFile(oracle.case09Diff.leftName, oracle.case09Diff.leftBase64));
    diffForm.set("right", namedFile(oracle.case09Diff.rightName, oracle.case09Diff.rightBase64));
    const diffResponse = await call("/diff", { method: "POST", body: diffForm });
    expect(diffResponse.status).toBe(200);
    const diffBody = (await diffResponse.json()) as { text: string };
    expect(diffBody.text).toBe(oracle.case09Diff.text);

    const mergeForm = new FormData();
    mergeForm.set("base", namedFile(oracle.case09Merge.baseName, oracle.case09Merge.baseBase64));
    mergeForm.set("left", namedFile(oracle.case09Merge.leftName, oracle.case09Merge.leftBase64));
    mergeForm.set("right", namedFile(oracle.case09Merge.rightName, oracle.case09Merge.rightBase64));
    mergeForm.set("leftAuthor", oracle.case09Merge.leftAuthor);
    mergeForm.set("rightAuthor", oracle.case09Merge.rightAuthor);
    mergeForm.set("date", oracle.case09Merge.date);
    const mergeResponse = await call("/merge", { method: "POST", body: mergeForm });
    expect(mergeResponse.status).toBe(200);
    const mergeBody = (await mergeResponse.json()) as { docxBase64: string; conflicts: unknown };
    expect(mergeBody.docxBase64).toBe(oracle.case09Merge.docxBase64);
    expect(mergeBody.conflicts).toEqual(oracle.case09Merge.conflicts);
    expect(mergeBody.conflicts).toHaveLength(1);
  });

  it("lints a playbook from yaml text with the same violations as Node", async () => {
    const form = new FormData();
    form.set("file", namedFile(oracle.lint.name, oracle.lint.docBase64));
    form.set("rules", oracle.lint.rules);
    const response = await call("/lint", { method: "POST", body: form });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { text: string; violations: unknown; exitCode: number };
    expect(body.text).toBe(oracle.lint.text);
    expect(body.violations).toEqual(oracle.lint.violations);
    expect(body.exitCode).toBe(1);
  });

  it("serves stateless MCP tool calls from base64 bytes", async () => {
    const headers = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    };
    const first = await call("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "vitest", version: "0.0.0" },
        },
      }),
    });
    expect(first.status).toBe(200);
    const second = await call("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "vitest-2", version: "0.0.0" },
        },
      }),
    });
    expect(second.status).toBe(200);
    const listed = await call("/mcp", {
      method: "POST",
      headers: { ...headers, "mcp-protocol-version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
    });
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { result: { tools: Array<{ name: string }> } };
    const names = listedBody.result.tools.map((tool) => tool.name).sort();
    expect(names).toEqual([
      "doc_accept_revisions",
      "doc_lint_playbook",
      "doc_list_revisions",
      "doc_read_text",
      "doc_reject_revisions",
      "doc_resolve_conflict",
      "doc_semantic_diff",
      "doc_three_way_merge",
      "doc_trace_merge",
    ]);
    const called = await call("/mcp", {
      method: "POST",
      headers: { ...headers, "mcp-protocol-version": "2025-11-25" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "doc_semantic_diff",
          arguments: {
            leftBase64: oracle.case02.leftBase64,
            leftName: oracle.case02.leftName,
            rightBase64: oracle.case02.rightBase64,
            rightName: oracle.case02.rightName,
          },
        },
      }),
    });
    expect(called.status).toBe(200);
    const calledBody = (await called.json()) as { result: { content: Array<{ text: string }> } };
    expect(calledBody.result.content[0]?.text).toContain(oracle.case02.text.trim());
  });

  it("reads redline text and rejects an oversized file before parsing it", async () => {
    const headers = {
      authorization: "Bearer test-token",
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
    };
    const read = await call("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "doc_read_text",
          arguments: { docBase64: oracle.case02.leftBase64, docName: oracle.case02.leftName, view: "accepted" },
        },
      }),
    });
    expect(read.status).toBe(200);
    const readBody = (await read.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(readBody.result.isError).toBeUndefined();
    expect(readBody.result.content[0]?.text).toContain("Services");

    const big = base64OfSize(2 * 1024 * 1024 + 1);
    const oversized = await call("/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "doc_semantic_diff",
          arguments: {
            leftBase64: big,
            leftName: "huge.docx",
            rightBase64: oracle.case02.leftBase64,
            rightName: oracle.case02.leftName,
          },
        },
      }),
    });
    expect(oversized.status).toBe(200);
    const oversizedBody = (await oversized.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(oversizedBody.result.isError).toBe(true);
    expect(oversizedBody.result.content[0]?.text).toContain("hosted server accepts");
  });

  it("refuses a free-plan merge and a file above the measured 2048 byte budget", () => {
    expect(() => assertMergeCpuBudget(false)).toThrow(/10 ms/);
    expect(() => assertMergeCpuBudget(false)).toThrow(/126,859/);
    expect(() => assertFileCpuBudget("contract.docx", FREE_CPU_MAX_FILE_BYTES + 1, false)).toThrow(/2048/);
    expect(() => assertFileCpuBudget("contract.docx", FREE_CPU_MAX_FILE_BYTES, false)).not.toThrow();
    expect(() => assertMergeCpuBudget(true)).not.toThrow();
    expect(() => assertFileCpuBudget("contract.docx", FREE_CPU_MAX_FILE_BYTES + 1, true)).not.toThrow();
  });

  it("rejects a non-docx upload with the shared package error", async () => {
    const form = new FormData();
    const fake = new File([Uint8Array.from([1, 2, 3, 4])], "notes.docx");
    form.set("left", fake);
    form.set("right", fake);
    const response = await call("/diff", { method: "POST", body: form });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error).toMatch(/not a \.docx package/);
  });
});
