# mergeclause-mcp

MCP server for [mergeclause](https://github.com/AnmolSahai/mergeclause). Tool names: `doc_semantic_diff`, `doc_three_way_merge`, `doc_resolve_conflict`, `doc_lint_playbook`, `doc_clause_blame`, `doc_read_text`, `doc_list_revisions`, `doc_accept_revisions`, `doc_reject_revisions`, `doc_trace_merge`, `license_status`. The document tools take filesystem paths. `license_status` is read-only and offline.

The CLI starts stdio with `mergeclause mcp`. For streamable HTTP, run `mergeclause mcp --http` or `mergeclause-mcp --http`. Both default to `http://127.0.0.1:8787/mcp`. Set `HOST` and `PORT` or pass `--host` and `--port` to change the address.

These tools can read and write local files. Set `MERGECLAUSE_MCP_TOKEN` to a strong random value to require `Authorization: Bearer <token>`. The server requires a token for any host other than `127.0.0.1`, `::1`, or `localhost`. `GET /health` stays public.
