import { handleInternal } from "./internal.js";
import { json } from "./http.js";
import { handleOauth } from "./oauth.js";

const OAUTH_PREFIXES = ["/.well-known/", "/oauth/"];

export async function handleHosted(request: Request, env: HostedEnv, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") return json({ ok: true });
  if (url.pathname === "/diff" || url.pathname === "/merge" || url.pathname === "/lint") return json({ error: "not_found" }, 404);
  if (!env.HOSTED_DB || !env.OAUTH_KV) return json({ error: "hosted_not_configured" }, 500);
  try {
    if (url.pathname.startsWith("/internal/")) return await handleInternal(request, env, url.pathname);
    if (isOauthPath(url.pathname)) return await handleOauth(request, env, ctx);
    return json({ error: "not_found" }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(JSON.stringify({ message: "hosted request failed", error: message, path: url.pathname }));
    return json({ error: "request_failed" }, 500);
  }
}

function isOauthPath(pathname: string): boolean {
  if (pathname === "/mcp" || pathname.startsWith("/mcp/")) return true;
  if (pathname === "/authorize" || pathname.startsWith("/authorize/")) return true;
  return OAUTH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function readHosted(env: Env): HostedEnv | undefined {
  const record = env as Env & Partial<HostedEnv>;
  if (record.HOSTED !== "true") return undefined;
  // A hosted deploy with a missing binding must not fall through to the open self-host routes.
  return record as HostedEnv;
}
