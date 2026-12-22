import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { MergeclauseError } from "mergeclause-core";
import { bearerMatches } from "./auth.js";
import { createServer } from "./server.js";

const MAX_BODY = 8 * 1024 * 1024;
export const DEFAULT_HTTP_HOST = "127.0.0.1";

export interface ServeHttpOptions {
  port?: number;
  host?: string;
  token?: string;
}

export interface HttpServerHandle {
  port: number;
  close: () => Promise<void>;
}

interface Session {
  server: McpServer;
  transport: WebStandardStreamableHTTPServerTransport;
}

export async function serveHttp(options: ServeHttpOptions = {}): Promise<HttpServerHandle> {
  const host = options.host ?? DEFAULT_HTTP_HOST;
  const port = options.port ?? 8787;
  const token = options.token;
  // These tools can read and write files with the server process's permissions.
  if (!token?.trim() && ![DEFAULT_HTTP_HOST, "::1", "localhost"].includes(host)) {
    throw new MergeclauseError(
      "Set MERGECLAUSE_MCP_TOKEN to serve HTTP beyond localhost, or use --host 127.0.0.1",
      3,
      "usage",
    );
  }
  const sessions = new Map<string, Session>();
  const http = createHttpServer((req, res) => {
    void handle(req, res, sessions, token).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: message }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(port, host, () => {
      http.off("error", reject);
      resolve();
    });
  });
  const address = http.address();
  const bound = typeof address === "object" && address !== null ? address.port : port;
  return {
    port: bound,
    close: () =>
      new Promise((resolve, reject) => {
        for (const session of sessions.values()) void session.server.close();
        sessions.clear();
        http.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  };
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  sessions: Map<string, Session>,
  token: string | undefined,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname !== "/mcp") {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
    return;
  }
  if (!bearerMatches(headerOne(req.headers.authorization), token)) {
    res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" });
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }
  const length = Number(req.headers["content-length"] ?? "0");
  if (Number.isFinite(length) && length > MAX_BODY) {
    res.writeHead(413, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "body too large" }));
    return;
  }
  const sessionHeader = headerOne(req.headers["mcp-session-id"]);
  let session = sessionHeader ? sessions.get(sessionHeader) : undefined;
  if (sessionHeader && !session) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "session not found" }));
    return;
  }
  if (!session) session = await openSession(sessions);
  const response = await session.transport.handleRequest(await toWebRequest(req));
  await writeWebResponse(res, response);
}

async function openSession(sessions: Map<string, Session>): Promise<Session> {
  const server = createServer();
  let session: Session | undefined;
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => crypto.randomUUID(),
    enableJsonResponse: true,
    onsessioninitialized: (id) => {
      if (!session) return;
      sessions.set(id, session);
    },
    onsessionclosed: (id) => {
      sessions.delete(id);
    },
  });
  session = { server, transport };
  await server.connect(transport);
  return session;
}

function headerOne(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const host = headerOne(req.headers.host) ?? "127.0.0.1";
  const url = new URL(req.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  const method = req.method ?? "GET";
  const bodyless = method === "GET" || method === "HEAD";
  return new Request(url, {
    method,
    headers,
    body: bodyless ? undefined : await readIncomingBody(req),
  });
}

async function readIncomingBody(req: IncomingMessage): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks);
}

async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    res.write(next.value);
  }
  res.end();
}
