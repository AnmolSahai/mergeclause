import { AuthorizationError, OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { accountForApiKey, getAccount, type Account } from "./accounts.js";
import { json } from "./http.js";
import {
  batchRejectedResponse,
  capReachedResponse,
  inspectRpc,
  readUsage,
  recordSuccessfulCall,
  replayRequest,
  toolCallSucceeded,
  withRemaining,
  type UsageSnapshot,
} from "./meter.js";
import { paidCpuEnabled } from "../bytes.js";
import { handleMcp } from "../mcp.js";

const HOSTED_SCOPE = "mcp:tools";
const MAX_MCP_BODY = 20 * 1024 * 1024;
const MAX_FORM = 16 * 1024;

type OauthEnv = HostedEnv & { OAUTH_PROVIDER?: OAuthHelpers };

const providers = new Map<string, OAuthProvider<OauthEnv>>();

export async function handleOauth(request: Request, env: HostedEnv, ctx: ExecutionContext): Promise<Response> {
  const resource = hostedResource(env);
  if (!resource) return json({ error: "hosted_resource_invalid" }, 500);
  return providerFor(resource).fetch(request, env, ctx);
}

function providerFor(resource: string): OAuthProvider<OauthEnv> {
  const existing = providers.get(resource);
  if (existing) return existing;
  const origin = new URL(resource).origin;
  const created = new OAuthProvider<OauthEnv>({
    apiRoute: "/mcp",
    apiHandler: { fetch: (request, env, ctx) => hostedToolCall(request, env, ctx) },
    defaultHandler: { fetch: (request, env) => handleAuthorize(request, env) },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    scopesSupported: [HOSTED_SCOPE],
    requiredScopes: [HOSTED_SCOPE],
    // Claude and ChatGPT publish a client-id metadata document. Cursor may also register a private-use redirect.
    clientIdMetadataDocumentEnabled: true,
    allowPrivateUseRedirectUris: true,
    resourceMetadata: {
      resource,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      resource_name: "mergeclause",
    },
    // Cursor sends the API key as a bearer token. OAuth access tokens are resolved from KV first.
    resolveExternalToken: async ({ token, env }) => {
      const account = await accountForApiKey(env.HOSTED_DB, token);
      if (!account) return null;
      return { props: { accountId: account.id }, audience: resource };
    },
  });
  providers.set(resource, created);
  return created;
}

async function hostedToolCall(request: Request, env: OauthEnv, ctx: ExecutionContext): Promise<Response> {
  const accountId = accountIdFrom(ctx.props);
  if (!accountId) return json({ error: "unauthorized" }, 401);
  const account = await getAccount(env.HOSTED_DB, accountId);
  if (!account) return json({ error: "unauthorized" }, 401);
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_MCP_BODY) return json({ error: "body too large" }, 413);
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_MCP_BODY) return json({ error: "body too large" }, 413);
  const view = inspectRpc(body);
  const usage = () => currentUsage(env.HOSTED_DB, account);
  const paidCpu = paidCpuEnabled(env);
  if (view.kind === "batch") return batchRejectedResponse();
  if (view.kind === "bill") {
    const before = await readUsage(env.HOSTED_DB, account, new Date());
    if (before.remaining <= 0) return capReachedResponse(view.id, before);
    const response = await handleMcp(replayRequest(request, body), { usage, paidCpu });
    if (!(await toolCallSucceeded(response))) return withRemaining(response, before.remaining);
    const after = await recordSuccessfulCall(env.HOSTED_DB, account, new Date());
    return withRemaining(response, after.remaining);
  }
  const response = await handleMcp(replayRequest(request, body), { usage, paidCpu });
  const snapshot = await usage();
  return withRemaining(response, snapshot.remaining);
}

async function currentUsage(db: D1Database, fallback: Account): Promise<UsageSnapshot> {
  const account = (await getAccount(db, fallback.id)) ?? fallback;
  return readUsage(db, account, new Date());
}

function accountIdFrom(props: unknown): string | undefined {
  if (!props || typeof props !== "object" || !("accountId" in props)) return undefined;
  const accountId = props.accountId;
  return typeof accountId === "string" && accountId.length > 0 && !accountId.includes(":") ? accountId : undefined;
}

async function handleAuthorize(request: Request, env: OauthEnv): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("method not allowed", { status: 405, headers: { allow: "GET, POST" } });
  }
  const oauth = env.OAUTH_PROVIDER;
  if (!oauth) return json({ error: "oauth_not_configured" }, 500);
  try {
    const authRequest = await oauth.parseAuthRequest(request);
    if (request.method === "GET") return await renderAuthorize(oauth, authRequest);
    return await submitAuthorize(request, env, oauth);
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    const message = error instanceof AuthorizationError ? error.description : "This authorization request could not be completed.";
    return htmlPage("Authorization error", `<p>${escapeHtml(message)}</p>`, 400);
  }
}

async function renderAuthorize(oauth: OAuthHelpers, authRequest: Awaited<ReturnType<OAuthHelpers["parseAuthRequest"]>>): Promise<Response> {
  const [consent, description] = await Promise.all([oauth.beginConsent(authRequest), oauth.describeConsent(authRequest)]);
  const headers = new Headers(consent.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("referrer-policy", "no-referrer");
  if (!headers.has("content-security-policy")) {
    headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  }
  return new Response(consentPage(description, consent.handle), { status: 200, headers });
}

async function submitAuthorize(request: Request, env: OauthEnv, oauth: OAuthHelpers): Promise<Response> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_FORM) return htmlPage("Authorization error", "<p>The form is too large.</p>", 413);
  const form = await request.formData();
  const handle = form.get("handle");
  const decision = form.get("decision");
  if (typeof handle !== "string" || (decision !== "allow" && decision !== "deny")) {
    return htmlPage("Authorization error", "<p>The consent form is missing a field.</p>", 400);
  }
  if (decision === "deny") {
    const denied = await oauth.denyConsent(request, handle);
    return redirectWith(denied.headers, denied.redirectTo);
  }
  const apiKey = form.get("apiKey");
  if (typeof apiKey !== "string" || apiKey.trim().length === 0) {
    return htmlPage("API key required", "<p>Paste the mergeclause API key for the account you want to connect.</p>", 400);
  }
  const account = await accountForApiKey(env.HOSTED_DB, apiKey);
  if (!account) return htmlPage("API key rejected", "<p>That API key is not valid.</p>", 401);
  const approved = await oauth.approveConsent(request, handle);
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: account.id,
    metadata: { accountId: account.id },
    scope: grantedScope(approved.request.scope),
    props: { accountId: account.id },
  });
  return redirectWith(approved.headers, redirectTo);
}

function grantedScope(requested: string[]): string[] {
  const known = requested.filter((scope) => scope === HOSTED_SCOPE);
  if (known.length > 0) return known;
  return [HOSTED_SCOPE];
}

function redirectWith(source: Headers, location: string): Response {
  const headers = new Headers(source);
  if (!headers.has("location")) headers.set("location", location);
  return new Response(null, { status: 302, headers });
}

function consentPage(
  description: { clientName: string; clientDomain?: string; redirectHost: string; redirectIsLoopback: boolean; scope: string[] },
  handle: string,
): string {
  const domain = description.clientDomain ? `<p>Published by ${escapeHtml(description.clientDomain)}.</p>` : "";
  const loopback = description.redirectIsLoopback ? "<p>This redirect goes to a program on this computer.</p>" : "";
  const scopes = description.scope.length === 0 ? "mcp:tools" : description.scope.map((scope) => escapeHtml(scope)).join(", ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Connect mergeclause</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 2rem auto; max-width: 36rem; line-height: 1.45; color: #17211c; }
    label { display: block; margin: 1rem 0 0.35rem; }
    input { width: 100%; box-sizing: border-box; padding: 0.5rem; }
    button { margin: 1rem 0.5rem 0 0; padding: 0.45rem 0.8rem; }
  </style>
</head>
<body>
  <h1>Connect mergeclause</h1>
  <p><strong>${escapeHtml(description.clientName)}</strong> is asking to call mergeclause tools.</p>
  ${domain}
  <p>After you allow this, tokens are sent to <strong>${escapeHtml(description.redirectHost)}</strong>.</p>
  ${loopback}
  <p>Scope: ${scopes}.</p>
  <p>Paste the API key for your account. The key is checked and is not stored in the grant. The Free plan may store documents. The Hosted plan ($19/month) has no data storage.</p>
  <form method="post">
    <input type="hidden" name="handle" value="${escapeHtml(handle)}">
    <label for="apiKey">API key</label>
    <input id="apiKey" name="apiKey" type="password" autocomplete="off" spellcheck="false" required>
    <button type="submit" name="decision" value="allow">Allow</button>
    <button type="submit" name="decision" value="deny">Deny</button>
  </form>
</body>
</html>`;
}

function htmlPage(title: string, body: string, status: number): Response {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function escapeHtml(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;").replace(/'/gu, "&#39;");
}

export function hostedResource(env: HostedEnv): string | undefined {
  const value = env.HOSTED_RESOURCE?.trim() || "https://mcp.mergeclause.com/mcp";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.username || url.password || url.search || url.hash) return undefined;
  if (url.pathname !== "/mcp") return undefined;
  const host = url.hostname;
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (url.protocol === "http:" && loopback) return url.toString();
  if (url.protocol !== "https:") return undefined;
  if (url.hostname !== host.toLowerCase()) return undefined;
  return url.toString();
}
