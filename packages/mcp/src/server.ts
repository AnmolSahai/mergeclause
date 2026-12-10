import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  PRODUCT_SLUG,
  PRODUCT_VERSION,
  blameFile,
  formatMergeConflicts,
  formatSemanticDiff,
  formatViolations,
  licenseStatus,
  lintFile,
  listRevisionReport,
  mergeFiles,
  plainDocumentText,
  semanticDiffFiles,
  traceFiles,
  writeRevisedCopy,
  type MergeResult,
  type ResolutionChoice,
} from "mergeclause-core";

export const TOOL_NAMES = [
  "doc_semantic_diff",
  "doc_three_way_merge",
  "doc_resolve_conflict",
  "doc_lint_playbook",
  "doc_clause_blame",
  "doc_read_text",
  "doc_list_revisions",
  "doc_accept_revisions",
  "doc_reject_revisions",
  "doc_trace_merge",
  "license_status",
] as const;

export function createServer(): McpServer {
  const server = new McpServer({ name: PRODUCT_SLUG, version: PRODUCT_VERSION });

  server.registerTool(
    "doc_semantic_diff",
    {
      description: "Semantically diff two .docx or .pdf contracts. Formatting and renumbering noise is suppressed.",
      annotations: { title: "Semantic diff", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        leftPath: z.string().describe("Path to the left .docx or .pdf"),
        rightPath: z.string().describe("Path to the right .docx or .pdf"),
      },
    },
    async ({ leftPath, rightPath }) => {
      const diff = await semanticDiffFiles(leftPath, rightPath, true);
      return textResult(`${formatSemanticDiff(diff)}\n\n${JSON.stringify(diff, null, 2)}`);
    },
  );

  server.registerTool(
    "doc_three_way_merge",
    {
      description: "Three-way merge base, left, and right .docx files into native tracked changes. Overlaps become margin comments.",
      annotations: { title: "Three-way merge", readOnlyHint: false, destructiveHint: false },
      inputSchema: {
        basePath: z.string(),
        leftPath: z.string(),
        rightPath: z.string(),
        outPath: z.string(),
        leftAuthor: z.string().optional(),
        rightAuthor: z.string().optional(),
        conflictsPath: z.string().optional(),
      },
    },
    async ({ basePath, leftPath, rightPath, outPath, leftAuthor, rightAuthor, conflictsPath }) => {
      const result = await mergeFiles({
        basePath,
        leftPath,
        rightPath,
        outPath,
        ...(leftAuthor ? { leftAuthor } : {}),
        ...(rightAuthor ? { rightAuthor } : {}),
        ...(conflictsPath ? { conflictsPath } : {}),
      });
      return textResult(mergeToolText(result));
    },
  );

  server.registerTool(
    "doc_resolve_conflict",
    {
      description: "Re-run a three-way merge with explicit left, right, or base choices for conflict ids.",
      annotations: { title: "Resolve conflict", readOnlyHint: false, destructiveHint: false },
      inputSchema: {
        basePath: z.string(),
        leftPath: z.string(),
        rightPath: z.string(),
        outPath: z.string(),
        resolutions: z.array(z.object({ id: z.string(), choice: z.enum(["left", "right", "base"]) })),
        leftAuthor: z.string().optional(),
        rightAuthor: z.string().optional(),
        conflictsPath: z.string().optional(),
      },
    },
    async ({ basePath, leftPath, rightPath, outPath, resolutions, leftAuthor, rightAuthor, conflictsPath }) => {
      const map: Record<string, ResolutionChoice> = {};
      for (const resolution of resolutions) map[resolution.id] = resolution.choice;
      const result = await mergeFiles({
        basePath,
        leftPath,
        rightPath,
        outPath,
        resolutions: map,
        ...(leftAuthor ? { leftAuthor } : {}),
        ...(rightAuthor ? { rightAuthor } : {}),
        ...(conflictsPath ? { conflictsPath } : {}),
      });
      return textResult(mergeToolText(result));
    },
  );

  server.registerTool(
    "doc_lint_playbook",
    {
      description: "Lint a .docx or .pdf contract against a YAML playbook. Exit-style status is included in the JSON.",
      annotations: { title: "Playbook lint", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        docPath: z.string(),
        rulesPath: z.string(),
      },
    },
    async ({ docPath, rulesPath }) => {
      const violations = await lintFile(docPath, rulesPath);
      const body = {
        status: violations.length === 0 ? "pass" : "violation",
        exitCode: violations.length === 0 ? 0 : 1,
        violations,
      };
      return textResult(`${formatViolations(violations)}\n\n${JSON.stringify(body, null, 2)}`);
    },
  );

  server.registerTool(
    "doc_clause_blame",
    {
      description: "Blame each clause in a file stored in a .mergeclause repository.",
      annotations: { title: "Clause blame", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        repoPath: z.string(),
        filePath: z.string(),
      },
    },
    async ({ repoPath, filePath }) => {
      const entries = await blameFile(repoPath, filePath);
      return textResult(JSON.stringify(entries, null, 2));
    },
  );

  server.registerTool(
    "doc_read_text",
    {
      description: "Read the accepted or rejected plain text of a redlined .docx.",
      annotations: { title: "Read redline text", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        docPath: z.string(),
        view: z.enum(["accepted", "rejected"]),
      },
    },
    async ({ docPath, view }) => textResult(await plainDocumentText(docPath, view)),
  );

  server.registerTool(
    "doc_list_revisions",
    {
      description: "List tracked changes with author, date, type, location, and counts as JSON.",
      annotations: { title: "List revisions", readOnlyHint: true, destructiveHint: false },
      inputSchema: { docPath: z.string() },
    },
    async ({ docPath }) => {
      const report = await listRevisionReport(docPath);
      return textResult(JSON.stringify(report, null, 2));
    },
  );

  server.registerTool(
    "doc_accept_revisions",
    {
      description: "Accept every tracked change in a .docx, or only those by one author, and write a new file.",
      annotations: { title: "Accept revisions", readOnlyHint: false, destructiveHint: false },
      inputSchema: {
        docPath: z.string(),
        outPath: z.string(),
        author: z.string().optional(),
      },
    },
    async ({ docPath, outPath, author }) => {
      await writeRevisedCopy(docPath, outPath, "accept", author);
      return textResult(`accepted -> ${outPath}`);
    },
  );

  server.registerTool(
    "doc_reject_revisions",
    {
      description: "Reject every tracked change in a .docx, or only those by one author, and write a new file.",
      annotations: { title: "Reject revisions", readOnlyHint: false, destructiveHint: false },
      inputSchema: {
        docPath: z.string(),
        outPath: z.string(),
        author: z.string().optional(),
      },
    },
    async ({ docPath, outPath, author }) => {
      await writeRevisedCopy(docPath, outPath, "reject", author);
      return textResult(`rejected -> ${outPath}`);
    },
  );

  server.registerTool(
    "doc_trace_merge",
    {
      description:
        "Report accepted text in a merged .docx that is not traceable to the base, left, or right documents. Same-sentence overlaps stay conflicts and are not spliced.",
      annotations: { title: "Trace merge text", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        basePath: z.string(),
        leftPath: z.string(),
        rightPath: z.string(),
        mergedPath: z.string(),
      },
    },
    async ({ basePath, leftPath, rightPath, mergedPath }) => {
      const issues = await traceFiles(basePath, leftPath, rightPath, mergedPath);
      return textResult(JSON.stringify({ issues }, null, 2));
    },
  );

  server.registerTool(
    "license_status",
    {
      description:
        "Read the local Community or commercial license. Offline and read-only. Does not phone home, and does not change AGPL behavior.",
      inputSchema: {},
      annotations: { title: "License status", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      const status = await licenseStatus();
      return textResult(`${status.message}\n\n${JSON.stringify(status, null, 2)}`);
    },
  );

  return server;
}

export async function serveStdio(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

function textResult(text: string): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text }] };
}

function mergeToolText(result: MergeResult): string {
  const body = JSON.stringify(publicMerge(result), null, 2);
  const summary = formatMergeConflicts(result.conflicts);
  return summary ? `${summary}\n\n${body}` : body;
}

function publicMerge(result: { conflicts: unknown[]; untouchedParaIds: string[]; revisionIds: number[]; revisionIdsMonotonic: boolean; commentIds: string[] }): unknown {
  return {
    conflicts: result.conflicts,
    untouchedParaIds: result.untouchedParaIds,
    revisionIds: result.revisionIds,
    revisionIdsMonotonic: result.revisionIdsMonotonic,
    commentIds: result.commentIds,
    warnings: "warnings" in result ? result.warnings : [],
  };
}
