# Cloudflare Workers

Self-hosting is allowed under AGPLv3. If you modify mergeclause and let others use it over a network, you must offer them your source, qualify for the Community license, or buy a commercial license.

This page is the self-host Worker (`wrangler.jsonc`). It is stateless. It does not use D1, R2, Durable Objects, or `.mergeclause` history. Request bodies are parsed and discarded. Nothing is written back to Cloudflare storage.

The hosted MCP server is a second config, `wrangler.hosted.jsonc`, on `https://mcp.mergeclause.com/mcp`. That config stores accounts and monthly call counts. It still does not store contracts. See [hosted MCP](../hosted-mcp.md).

`POST /diff`, `POST /merge`, and `POST /lint` take `multipart/form-data`. `/diff` accepts `.docx` and `.pdf`. `/merge` accepts three `.docx` files and returns JSON: `docxBase64` plus `conflicts`. `/lint` accepts a document and playbook YAML (`rules` as a file or a text field). `GET /health` returns `{ "ok": true }`.

```bash
curl -sS -F left=@a.docx -F right=@b.pdf \
  -H "Authorization: Bearer $MERGECLAUSE_TOKEN" \
  "$MERGECLAUSE_URL/diff"

curl -sS -F base=@base.docx -F left=@left.docx -F right=@right.docx \
  -F leftAuthor="Tax Counsel" -F rightAuthor="Privacy Counsel" \
  -H "Authorization: Bearer $MERGECLAUSE_TOKEN" \
  "$MERGECLAUSE_URL/merge"
```

Auth is off when `MERGECLAUSE_TOKEN` is unset. Set it with `wrangler secret put MERGECLAUSE_TOKEN` from `deploy/cloudflare`. The comparison hashes both values before checking them. `/health` stays open.

`wrangler.jsonc` leaves `workers_dev` and preview URLs off. Turn `workers_dev` on, or add a route, when you want a public hostname. Neither config sets `limits.cpu_ms`, so `wrangler deploy` uploads on the free plan and on Workers Paid. The free CPU budget stays 10 ms. The paid budget stays the platform default of 30 seconds. Uncomment `"limits": { "cpu_ms": 60000 }` only on Workers Paid; the free-plan API rejects that field and does not replace the Worker. On the free budget the Worker refuses a three-way merge before it runs, and it refuses any file over 2,048 bytes before it parses, both as a tool error rather than a Cloudflare 1102 page. Set `WORKERS_PAID_CPU` to `true` on a paid account to accept files up to 2 MB.

Two shims live in this directory, not in the published packages. `shims/node-module.ts` supplies `createRequire().resolve`, which workerd does not. `src/index.ts` loads `pdf.worker.mjs` and assigns it to `globalThis.pdfjsWorker`, because workerd cannot dynamic-import the `file://` URL pdf.js would otherwise use.

## MCP

`/mcp` is stateless streamable HTTP. Each request builds a new server. Tools take base64 document bytes (`doc_semantic_diff`, `doc_three_way_merge`, `doc_resolve_conflict`, `doc_lint_playbook`, `doc_read_text`, `doc_list_revisions`, `doc_accept_revisions`, `doc_reject_revisions`, `doc_trace_merge`). `doc_clause_blame` is not included; it needs a repository, and this Worker does not store one. A shared in-memory server cannot take a second `initialize` (`Server already initialized`). Keeping that session would need a Durable Object, which this version does not add.

## Deploy

From a checkout, after `pnpm install` at the repository root:

```bash
pnpm --dir deploy/cloudflare exec wrangler deploy
```

`pnpm --dir deploy/cloudflare exec wrangler deploy --dry-run` bundles the Worker and does not upload it.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/AnmolSahai/mergeclause)

The button only works once this repository is public. Cloudflare does not fully support monorepos: a subdirectory in the button URL is deployed as its own repository, and this Worker imports `packages/core`. Use the `wrangler deploy` command above from a full checkout.
