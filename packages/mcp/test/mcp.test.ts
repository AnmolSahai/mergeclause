import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { generateAll } from "../../../torture-tests/generate.ts";
import { TOOL_NAMES, createServer } from "../src/index.js";

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "mergeclause-mcp-"));
  await generateAll(root);
});

describe("mcp", () => {
  it("exposes the contract tools and runs a semantic diff", async () => {
    const server = createServer();
    const client = new Client({ name: "mergeclause-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    const licenseTool = listed.tools.find((tool) => tool.name === "license_status");
    expect(licenseTool?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    const result = await client.callTool({
      name: "doc_semantic_diff",
      arguments: {
        leftPath: join(root, "02-sneaky-pdf-return/msa.docx"),
        rightPath: join(root, "02-sneaky-pdf-return/return.pdf"),
      },
    });
    const text = JSON.stringify(result);
    expect(text).toContain("NUMERIC_MUTATION");
    expect(text).toContain("NEGATION_FLIP");
    await client.close();
    await server.close();
  });

  it("reports license status offline", async () => {
    const previousLicense = process.env.MERGECLAUSE_LICENSE;
    const previousXdg = process.env.XDG_CONFIG_HOME;
    delete process.env.MERGECLAUSE_LICENSE;
    process.env.XDG_CONFIG_HOME = await mkdtemp(join(tmpdir(), "mergeclause-mcp-license-"));
    try {
      const server = createServer();
      const client = new Client({ name: "mergeclause-test", version: "0.0.0" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const result = await client.callTool({ name: "license_status", arguments: {} });
      expect(JSON.stringify(result)).toContain("No commercial license found (open-source AGPLv3 use is free)");
      await client.close();
      await server.close();
    } finally {
      if (previousLicense === undefined) delete process.env.MERGECLAUSE_LICENSE;
      else process.env.MERGECLAUSE_LICENSE = previousLicense;
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
    }
  });
});
