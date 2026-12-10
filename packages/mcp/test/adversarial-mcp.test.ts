import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { adversarialCases } from "../../../torture-tests/adversarial.ts";
import { createServer } from "../src/server.js";

describe("adversarial mcp", () => {
  it("merges each corpus case and reads revisions", async () => {
    const cases = await adversarialCases();
    const root = await mkdtemp(join(tmpdir(), "mergeclause-adv-mcp-"));
    const server = createServer();
    const client = new Client({ name: "mergeclause-adv", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    for (const item of cases) {
      const dir = join(root, item.name);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "base.docx"), item.base);
      await writeFile(join(dir, "left.docx"), item.left);
      await writeFile(join(dir, "right.docx"), item.right);
      const merged = await client.callTool({
        name: "doc_three_way_merge",
        arguments: {
          basePath: join(dir, "base.docx"),
          leftPath: join(dir, "left.docx"),
          rightPath: join(dir, "right.docx"),
          outPath: join(dir, "mcp.docx"),
          leftAuthor: item.leftAuthor,
          rightAuthor: item.rightAuthor,
          conflictsPath: join(dir, "conflicts.json"),
        },
      });
      expect(JSON.stringify(merged).length).toBeGreaterThan(20);
    }
    const revisions = await client.callTool({
      name: "doc_list_revisions",
      arguments: { docPath: join(root, "12-preexisting-edit/mcp.docx") },
    });
    expect(JSON.stringify(revisions)).toContain("Original Author");
    const text = await client.callTool({
      name: "doc_read_text",
      arguments: { docPath: join(root, "17-tabs/mcp.docx"), view: "rejected" },
    });
    expect(JSON.stringify(text)).toContain("Hello");
    const traced = await client.callTool({
      name: "doc_trace_merge",
      arguments: {
        basePath: join(root, "11-sentence-split/base.docx"),
        leftPath: join(root, "11-sentence-split/left.docx"),
        rightPath: join(root, "11-sentence-split/right.docx"),
        mergedPath: join(root, "11-sentence-split/mcp.docx"),
      },
    });
    expect(JSON.stringify(traced)).not.toContain("reason");
    await client.close();
    await server.close();
  });
});
