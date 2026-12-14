import { createServer } from "../../../packages/mcp/dist/index.js";
import { WebStandardStreamableHTTPServerTransport } from "../../../packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/webStandardStreamableHttp.js";

const server = createServer();
const transport = new WebStandardStreamableHTTPServerTransport({
  sessionIdGenerator: () => crypto.randomUUID(),
  enableJsonResponse: true,
});
const connected = server.connect(transport);

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname !== "/mcp") return Response.json({ error: "not found" }, { status: 404 });
    await connected;
    return transport.handleRequest(request);
  },
};
