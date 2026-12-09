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
  it("exposes the five contract tools and runs a semantic diff", async () => {
    const server = createServer();
    const client = new Client({ name: "mergeclause-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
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
});
