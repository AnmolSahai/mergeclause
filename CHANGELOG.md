# Changelog

## 0.2.0

- Added `mergeclause-core/browser` for comparing DOCX bytes and open PDF.js documents in memory. See the [browser guide](docs/launch/browser-core.md).
- Fixed false replacements and missing conflict comments in Word documents without unique paragraph IDs. Grouped currency amounts now count as one number in playbooks, and clause numbering no longer counts toward a unit cap.
- Merged DOCX archives use the same ZIP timestamps across time zones.
- Hosted MCP ignores delayed billing updates that would reactivate a canceled subscription or cancel its replacement.
- Local MCP over HTTP now defaults to `127.0.0.1`. To serve other machines or run the Docker HTTP service, set `MERGECLAUSE_MCP_TOKEN` and send it as a bearer token.
- Upgraded to Zod 4.6.6 to address [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). The schemas exported by `mergeclause-core` now use Zod 4 types and methods. If you use these schemas directly, review the [migration guide](https://zod.dev/v4/changelog) and update any checks for specific validation messages or issue codes. MCP tool input schemas now omit `additionalProperties: false`.
- `mergeclause text --accepted` and `--rejected` print a redline as accepted or rejected text. `revisions --json` lists author, date, type, and location. `accept` and `reject` write a new file, for every author or one `--author`. `trace` reports accepted text that did not come from base, left, or right.
- The same five operations are MCP tools: `doc_read_text`, `doc_list_revisions`, `doc_accept_revisions`, `doc_reject_revisions`, and `doc_trace_merge`.
- Same-sentence overlaps stay conflicts. Existing revisions, tabs, breaks, fields, images, tables, numbering, and CJK edits are preserved instead of being flattened or spliced into text neither side wrote.
