#!/usr/bin/env node
import { DEFAULT_HTTP_HOST, serveHttp } from "./http.js";
import { serveStdio } from "./server.js";

function flagValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

async function main(): Promise<void> {
  if (!process.argv.includes("--http")) {
    await serveStdio();
    return;
  }
  const portText = flagValue("--port") ?? process.env.PORT ?? "8787";
  const host = flagValue("--host") ?? process.env.HOST ?? DEFAULT_HTTP_HOST;
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`invalid port ${portText}`);
  const token = process.env.MERGECLAUSE_MCP_TOKEN;
  const handle = await serveHttp({
    host,
    port,
    token: token && token.length > 0 ? token : undefined,
  });
  process.stderr.write(`mergeclause-mcp http://${host}:${handle.port}\n`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
