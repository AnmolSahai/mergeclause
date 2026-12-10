# mergeclause-mcp

MCP server for [mergeclause](https://github.com/AnmolSahai/mergeclause). Tool names: `doc_semantic_diff`, `doc_three_way_merge`, `doc_resolve_conflict`, `doc_lint_playbook`, `doc_clause_blame`, `doc_read_text`, `doc_list_revisions`, `doc_accept_revisions`, `doc_reject_revisions`, `doc_trace_merge`, `license_status`. The document tools take filesystem paths. `license_status` is read-only and offline.

The CLI starts stdio with `mergeclause mcp`. `mergeclause mcp --http` and `mergeclause-mcp --http` serve streamable HTTP on port 8787 (`PORT`, `--port`, `--host`). `MERGECLAUSE_MCP_TOKEN` requires `Authorization: Bearer`. `GET /health` does not.
