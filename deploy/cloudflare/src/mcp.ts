import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import {
  PRODUCT_SLUG,
  PRODUCT_VERSION,
  formatMergeConflicts,
  formatSemanticDiff,
  formatViolations,
  type MergeResult,
  type ResolutionChoice,
} from "../../../packages/core/src/index.js";
import { base64ToBytes, bytesToBase64 } from "./bytes.js";
import { diffUploads, lintUpload, mergeUploads } from "./documents.js";

const MAX_BODY = 20 * 1024 * 1024;

export const BYTE_TOOL_NAMES = [
  "doc_semantic_diff",
  "doc_three_way_merge",
  "doc_resolve_conflict",
  "doc_lint_playbook",
] as const;

/** Not counted against the hosted monthly cap. */
export const HOSTED_USAGE_TOOL = "usage";

export interface HostedUsageReport {
  plan: "free" | "paid";
  limit: number;
  used: number;
  remaining: number;
  month: string;
  resets: string;
}

function textResult(text: string): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text }] };
}

function fileFromBase64(name: string, encoded: string): File {
  const bytes = base64ToBytes(encoded);
  return new File([bytes], name);
}

function resolutionMap(resolutions: Array<{ id: string; choice: ResolutionChoice }>): Record<string, ResolutionChoice> {
  const map: Record<string, ResolutionChoice> = {};
  for (const resolution of resolutions) map[resolution.id] = resolution.choice;
  return map;
}

function createByteServer(usage?: () => Promise<HostedUsageReport>): McpServer {
  const server = new McpServer({ name: PRODUCT_SLUG, version: PRODUCT_VERSION });
  if (usage) {
    server.registerTool(
      HOSTED_USAGE_TOOL,
      {
        description:
          "Show this hosted account's plan and how many tool calls remain in the current UTC month. This call is not counted. Contracts are not stored.",
        inputSchema: {},
        annotations: { title: "Usage", readOnlyHint: true, destructiveHint: false },
      },
      async () => {
        const report = await usage();
        return textResult(
          `${report.remaining} tool calls remaining in ${report.month} (${report.plan}, ${report.used}/${report.limit}).\n\n${JSON.stringify(report, null, 2)}`,
        );
      },
    );
  }

  server.registerTool(
    "doc_semantic_diff",
    {
      description: "Semantically diff two .docx or .pdf contracts given as base64. Formatting and renumbering noise is suppressed. There is no filesystem.",
      annotations: { title: "Semantic diff", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        leftBase64: z.string().describe("Base64 bytes of the left .docx or .pdf"),
        leftName: z.string().describe("File name, including .docx or .pdf"),
        rightBase64: z.string(),
        rightName: z.string(),
        semantic: z.boolean().optional(),
      },
    },
    async ({ leftBase64, leftName, rightBase64, rightName, semantic }) => {
      const diff = await diffUploads(fileFromBase64(leftName, leftBase64), fileFromBase64(rightName, rightBase64), semantic !== false);
      return textResult(`${formatSemanticDiff(diff)}\n\n${JSON.stringify(diff, null, 2)}`);
    },
  );

  server.registerTool(
    "doc_three_way_merge",
    {
      description: "Three-way merge of three base64 .docx files into native tracked changes. The result includes conflicts and the merged .docx as base64. Overlaps become margin comments.",
      annotations: { title: "Three-way merge", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        baseBase64: z.string(),
        baseName: z.string(),
        leftBase64: z.string(),
        leftName: z.string(),
        rightBase64: z.string(),
        rightName: z.string(),
        leftAuthor: z.string().optional(),
        rightAuthor: z.string().optional(),
        date: z.string().optional(),
      },
    },
    async ({ baseBase64, baseName, leftBase64, leftName, rightBase64, rightName, leftAuthor, rightAuthor, date }) => {
      const result = await mergeUploads(
        fileFromBase64(baseName, baseBase64),
        fileFromBase64(leftName, leftBase64),
        fileFromBase64(rightName, rightBase64),
        {
          ...(leftAuthor ? { leftAuthor } : {}),
          ...(rightAuthor ? { rightAuthor } : {}),
          ...(date ? { date } : {}),
        },
      );
      return textResult(mergeToolText(result));
    },
  );

  server.registerTool(
    "doc_resolve_conflict",
    {
      description: "Re-run a three-way merge of base64 .docx files with explicit left, right, or base choices for conflict ids.",
      annotations: { title: "Resolve conflict", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        baseBase64: z.string(),
        baseName: z.string(),
        leftBase64: z.string(),
        leftName: z.string(),
        rightBase64: z.string(),
        rightName: z.string(),
        resolutions: z.array(z.object({ id: z.string(), choice: z.enum(["left", "right", "base"]) })),
        leftAuthor: z.string().optional(),
        rightAuthor: z.string().optional(),
        date: z.string().optional(),
      },
    },
    async ({ baseBase64, baseName, leftBase64, leftName, rightBase64, rightName, resolutions, leftAuthor, rightAuthor, date }) => {
      const result = await mergeUploads(
        fileFromBase64(baseName, baseBase64),
        fileFromBase64(leftName, leftBase64),
        fileFromBase64(rightName, rightBase64),
        {
          resolutions: resolutionMap(resolutions),
          ...(leftAuthor ? { leftAuthor } : {}),
          ...(rightAuthor ? { rightAuthor } : {}),
          ...(date ? { date } : {}),
        },
      );
      return textResult(mergeToolText(result));
    },
  );

  server.registerTool(
    "doc_lint_playbook",
    {
      description: "Lint a base64 .docx or .pdf contract against YAML playbook text. Clause history is not available on this stateless Worker.",
      annotations: { title: "Playbook lint", readOnlyHint: true, destructiveHint: false },
      inputSchema: {
        docBase64: z.string(),
        docName: z.string(),
        rulesYaml: z.string(),
      },
    },
    async ({ docBase64, docName, rulesYaml }) => {
      const violations = await lintUpload(fileFromBase64(docName, docBase64), rulesYaml);
      const body = {
        status: violations.length === 0 ? "pass" : "violation",
        exitCode: violations.length === 0 ? 0 : 1,
        violations,
      };
      return textResult(`${formatViolations(violations)}\n\n${JSON.stringify(body, null, 2)}`);
    },
  );

  return server;
}

function mergeToolText(result: MergeResult): string {
  const body = JSON.stringify({ ...publicMerge(result), docxBase64: bytesToBase64(result.docx) }, null, 2);
  const summary = formatMergeConflicts(result.conflicts);
  return summary ? `${summary}\n\n${body}` : body;
}

function publicMerge(result: { conflicts: unknown[]; untouchedParaIds: string[]; revisionIds: number[]; revisionIdsMonotonic: boolean; commentIds: string[] }): {
  conflicts: unknown[];
  untouchedParaIds: string[];
  revisionIds: number[];
  revisionIdsMonotonic: boolean;
  commentIds: string[];
} {
  return {
    conflicts: result.conflicts,
    untouchedParaIds: result.untouchedParaIds,
    revisionIds: result.revisionIds,
    revisionIdsMonotonic: result.revisionIdsMonotonic,
    commentIds: result.commentIds,
  };
}

/**
 * One server and one stateless transport per request. The SDK rejects a second
 * initialize on a shared server, and it rejects reuse of a stateless transport.
 * Clients send initialize and tools/call as separate requests; each request
 * stands alone, so no Durable Object is required. Blame is omitted: it needs
 * a repository this Worker does not store.
 */
export async function handleMcp(request: Request, options?: { usage?: () => Promise<HostedUsageReport> }): Promise<Response> {
  const server = createByteServer(options?.usage);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: MAX_BODY,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await transport.close();
    await server.close();
  }
}
