import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateAll } from "../../../torture-tests/generate.ts";
import { serveHttp, type HttpServerHandle } from "../src/index.js";

let root = "";
let server: HttpServerHandle;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "mergeclause-mcp-http-"));
  await generateAll(root);
  server = await serveHttp({ host: "127.0.0.1", port: 0, token: "test-token" });
});

afterAll(async () => {
  await server.close();
});

describe("mcp http", () => {
  it("defaults to a local listener when no token is set", async () => {
    const local = await serveHttp({ port: 0 });
    try {
      const health = await fetch(`http://127.0.0.1:${local.port}/health`);
      expect(health.status).toBe(200);
    } finally {
      await local.close();
    }
  });

  it.each([
    { host: "0.0.0.0" },
    { host: "::", token: "" },
    { host: "192.0.2.1", token: "   " },
  ])("requires a token before binding to $host", async (options) => {
    await expect(serveHttp({ ...options, port: 0 })).rejects.toThrow("MERGECLAUSE_MCP_TOKEN");
  });

  it("reports an occupied port to the caller", async () => {
    await expect(serveHttp({ port: server.port })).rejects.toMatchObject({ code: "EADDRINUSE" });
  });

  it("serves health without a token and rejects /mcp without one", async () => {
    const health = await fetch(`http://127.0.0.1:${server.port}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    const denied = await fetch(`http://127.0.0.1:${server.port}/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        authorization: "Bearer wrong",
      },
      body: "{}",
    });
    expect(denied.status).toBe(401);
  });

  it("diffs a mounted path over streamable HTTP for two clients", async () => {
    const first = await callDiff();
    const second = await callDiff();
    expect(first).toContain("NEGATION_FLIP");
    expect(second).toContain("NUMERIC_MUTATION");
  });
});

async function callDiff(): Promise<string> {
  const client = new Client({ name: "mergeclause-http-test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`), {
    requestInit: { headers: { Authorization: "Bearer test-token" } },
  });
  await client.connect(transport);
  try {
    const result = await client.callTool({
      name: "doc_semantic_diff",
      arguments: {
        leftPath: join(root, "02-sneaky-pdf-return/msa.docx"),
        rightPath: join(root, "02-sneaky-pdf-return/return.pdf"),
      },
    });
    return JSON.stringify(result);
  } finally {
    await client.close();
  }
}
