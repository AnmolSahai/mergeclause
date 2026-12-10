# MCP directory submissions

Do not submit any of these from the repository. Nothing in this file has been sent. Publish the npm packages first, then submit on launch day. The listing text below is paste-ready.

Checked on 2026-12-10.

## Paste-ready listing

Registry description, 77 characters, already in `server.json`:

```text
Three-way merge, semantic diff, and playbook lint for Word and PDF contracts.
```

One line for a README list:

```text
Three-way merge, semantic diff, and playbook lint for Word and PDF contracts.
```

Short description, for a form that allows a sentence:

```text
mergeclause merges two edited Word contracts into native tracked changes, diffs a .docx against a PDF, and lints a YAML playbook. Hosted MCP: https://mcp.mergeclause.com/mcp. Free tier 50 calls a month. $19/month for 1,000 calls. Auth is an mc_live_ bearer key or OAuth.
```

| Field | Value |
| --- | --- |
| Name | mergeclause |
| Registry name | `io.github.AnmolSahai/mergeclause` |
| Homepage | https://mergeclause.com |
| Repository | https://github.com/AnmolSahai/mergeclause |
| Remote | https://mcp.mergeclause.com/mcp |
| npm | `mergeclause-mcp` (stdio). Also `mergeclause` and `mergeclause-core`. Not on npm until launch. |
| Tools | `usage`, `doc_semantic_diff`, `doc_three_way_merge`, `doc_resolve_conflict`, `doc_lint_playbook`, `doc_read_text`, `doc_list_revisions`, `doc_accept_revisions`, `doc_reject_revisions`, `doc_trace_merge` |
| Auth | `Authorization: Bearer mc_live_...`, or OAuth |
| Support | hello@mergeclause.com |

## Official MCP registry

Docs: https://modelcontextprotocol.io/registry/quickstart and https://modelcontextprotocol.io/registry/remote-servers

Schema in `server.json`: `https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`

`packages/mcp/package.json` has `mcpName` set to `io.github.AnmolSahai/mergeclause`. That string has to match `server.json` `name`. The registry checks it on npm after the package is published.

1. Publish `mergeclause-core`, `mergeclause-mcp`, and `mergeclause` to npm. Do not publish them before launch.
2. Install the publisher. This downloads a binary. It does not publish:

```bash
curl -L "https://github.com/modelcontextprotocol/registry/releases/latest/download/mcp-publisher_$(uname -s | tr '[:upper:]' '[:lower:]')_$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/').tar.gz" | tar xz mcp-publisher
./mcp-publisher --help
```

3. From the repository root, validate without publishing:

```bash
./mcp-publisher validate
```

4. Log in with the GitHub account that owns `AnmolSahai`. The namespace is `io.github.AnmolSahai/`. A device code is printed. Complete it at https://github.com/login/device

```bash
./mcp-publisher login github
```

5. Publish only after validation and the npm publish of `mergeclause-mcp@0.1.0`:

```bash
./mcp-publisher publish
```

6. Confirm:

```bash
curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.AnmolSahai/mergeclause"
```

`server.json` lists both the npm package and the remote. If you publish before the npm package exists, the registry rejects the package entry. Either wait for npm, or publish a temporary file that keeps `remotes` and omits `packages`, then edit the version after npm publish. A remote-only publish does not prove you control `mcp.mergeclause.com`. GitHub login proves the `io.github.AnmolSahai` namespace.

The `description` field is limited to 100 characters. The committed description is 77.

## Smithery

Checked https://smithery.ai/ and https://www.smithery.ai/future on 2026-12-10.

Smithery's own page says the MCP proxy and managed identity shut down on October 31, 2026. What that page says stopped: server URLs on `run.tools` and `server.smithery.ai`, the Smithery API, Connect, Toolbox, accounts, API keys, and the CLI and SDKs. What it says remains: smithery.ai as a public directory of a curated set of verified servers, powered by Arcade. The page does not give a submit form. `https://smithery.ai/docs/build/publish` returned 404.

`smithery.yaml` in the repository root is the old stdio manifest (`npx -y mergeclause-mcp`). It is there for an indexer that still reads that file. It is not a submission.

On launch morning, open https://smithery.ai/future again. If a self-serve publish path is back, use the hosted URL `https://mcp.mergeclause.com/mcp` and the paste-ready description. Do not point anyone at a `server.smithery.ai` URL.

## Glama

Docs: https://glama.ai/mcp/faq

`glama.json` names `AnmolSahai` as a maintainer. The repository is under that personal account, so GitHub login can claim it. The file is still the published way to name maintainers.

1. Sign in to Glama with the GitHub account `AnmolSahai`.
2. On the servers page, choose Add MCP Server.
3. Repository: `https://github.com/AnmolSahai/mergeclause`
4. Display name: `mergeclause`
5. Description: the short paste-ready sentence above.
6. Glama builds from a Dockerfile and then runs the server to list tools. This repository's image `ENTRYPOINT` is the CLI, which exits when it is given no args. In the listing admin, set the container command to:

```text
mergeclause mcp
```

No environment variable is required for `tools/list`. Do not put a license key or an `mc_live_` key in the build.
7. After the build succeeds, claim the listing if it is not already yours. Admin is `/mcp/servers/AnmolSahai/mergeclause/admin`.
8. Copy the score badge URL Glama shows. The awesome-mcp-servers list rejects a pull request that does not link a Glama listing.

## mcp.so

Submit: https://mcp.so/submit

The form, checked on 2026-12-10, takes a repository URL and a project name. It also lists remote MCP servers. A free listing is reviewed before it goes live. A paid listing is a one-time $39 fee, publishes without review, and adds a verified badge, featured placement, and a dofollow link. Do not pay that fee as part of preparing the repository.

1. Open https://mcp.so/submit
2. Repository: `https://github.com/AnmolSahai/mergeclause`
3. Name: `mergeclause`
4. If the form has a remote-server type, also give `https://mcp.mergeclause.com/mcp`
5. Description: the short paste-ready sentence.
6. Submit the free listing. Leave the $39 option unchecked.

## awesome-mcp-servers

Repository: https://github.com/punkpeye/awesome-mcp-servers

Contributing: https://github.com/punkpeye/awesome-mcp-servers/blob/main/CONTRIBUTING.md

That file requires a backlink to a Glama listing, from the project README or as a badge, and it asks agents to add the backlink in the project repository first. Do this pull request after Glama has a listing. The list is for a server you install from a public GitHub repository. The hosted URL, by itself, belongs on the remote list below.

1. Fork `punkpeye/awesome-mcp-servers` and branch.
2. Edit `README.md`. Category: `### Legal`. On 2026-12-10 the Legal entries were ordered by owner login. Place the new line after `Angelthebestone/Normativa-colombiana-MCP` and before `ark-forge/mcp-eu-ai-act`. Re-read those lines first. The list moves.
3. Paste this line, and replace the badge with the real Glama badge once the listing exists. Do not open the pull request with a badge URL that 404s.

```markdown
- [AnmolSahai/mergeclause](https://github.com/AnmolSahai/mergeclause) [![AnmolSahai/mergeclause MCP server](https://glama.ai/mcp/servers/AnmolSahai/mergeclause/badges/score.svg)](https://glama.ai/mcp/servers/AnmolSahai/mergeclause) 📇 🏠 ☁️ 🍎 🪟 🐧 - Three-way merge, semantic diff, and playbook lint for Word and PDF contracts.
```

4. In the pull request, say the README links the Glama listing. `CONTRIBUTING.md` says that backlink is checked before merge.
5. One server per line. Do not add a second category.

## awesome-remote-mcp-servers

Repository: https://github.com/jaw9c/awesome-remote-mcp-servers

The README's contributing steps, checked on 2026-12-10: fork, add the server to the table, include name, category, URL, and authentication, then open a pull request. The contributing blurb says only OAuth 2.0 that follows the MCP spec. The table also contains API-key rows. This server implements OAuth 2.1 (PKCE, dynamic client registration, client ID metadata) and also accepts an `mc_live_` bearer key. Use the OAuth cell so the row matches the written rule.

1. Fork and branch.
2. Add one row to the "Remote MCP Server List" table. On 2026-12-10 the table was not strictly alphabetical. Put it with the other names that start with M, and match the rows around it.
3. Paste:

```markdown
| mergeclause | Legal | `https://mcp.mergeclause.com/mcp` | OAuth2.1 | [mergeclause](https://mergeclause.com) |
```

4. Open the pull request with the short description in the body. Do not add a `server.smithery.ai` URL.

## Claude connectors directory

Public submission exists. Docs, checked on 2026-12-10:

- https://claude.com/docs/connectors/building/submission
- Portal: https://claude.ai/directory/manage
- Policy: https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy
- Escalation: mcp-review@anthropic.com

A local stdio server is not accepted on its own. Submit the hosted URL.

Who can submit: a paid Claude plan (the docs name Pro, Max, Ultra, Team, and Enterprise). Free accounts cannot submit. Open the portal, choose Submit new, then MCP connector.

What the portal asks for, in order: connection URL, tools synced from the server, listing copy, use cases, company, authentication, data handling, a confirmation that every tool was tested, and seven policy acknowledgments.

Paste-ready listing fields:

| Field | Value |
| --- | --- |
| URL | `https://mcp.mergeclause.com/mcp` |
| Name | mergeclause |
| One-liner | Three-way merge, semantic diff, and playbook lint for Word and PDF contracts. |
| Description | mergeclause merges two edited Word contracts into native tracked changes, diffs a .docx against a PDF, and lints a YAML playbook. The hosted server does not store contracts. Document bytes are discarded after the request. Free tier: 50 tool calls per UTC month. $19/month for 1,000. Sign in with OAuth, or send an mc_live_ bearer key. |
| Documentation | https://github.com/AnmolSahai/mergeclause/blob/main/docs/hosted-mcp.md |
| Support contact | hello@mergeclause.com |
| Privacy policy | TODO. https://mergeclause.com/privacy returned HTTP 404 on 2026-12-10. Do not paste that URL until the page exists. |
| Homepage | https://mergeclause.com |
| Auth | OAuth required for the hosted server. The consent page takes the account's `mc_live_` key. Dynamic client registration and client ID metadata are enabled. |

Still to do before submitting:

- Tool annotations are in the source. `usage`, `doc_semantic_diff`, `doc_three_way_merge`, `doc_resolve_conflict`, `doc_lint_playbook`, `doc_read_text`, `doc_list_revisions`, `doc_trace_merge`, `doc_accept_revisions`, and `doc_reject_revisions` each have a `title`, `readOnlyHint`, and `destructiveHint` in `deploy/cloudflare/src/mcp.ts`. The read tools are marked read-only because the Worker returns a result and does not store the contract. `doc_accept_revisions` and `doc_reject_revisions` use the same annotations as the local server (`readOnlyHint: false`). The local server also marks `doc_three_way_merge` and `doc_resolve_conflict` `readOnlyHint: false` because they write an output file. Deploy that build, then re-list the tools from the live server before submitting.
- Privacy policy URL: TODO. `https://mergeclause.com/privacy` returned HTTP 404 on 2026-12-10 (with and without the trailing slash). Do not submit that URL until the page exists. What the server stores is written in `docs/hosted-mcp.md` under "What is stored".
- Support contact: hello@mergeclause.com
- An icon is required. Use the wordmark in `assets/`. Export a PNG. Do not submit an SVG unless the form accepts it.
- Test each hosted tool from Claude, or with MCP Inspector, before the Test & launch step. Do not paste the `mc_live_` key into the portal.
- The directory policy asks for a standard testing account. Have one ready if a reviewer emails. Do not commit the key.

A Community listing is the default after the automatic scan. Verified is a separate review. Review time is not published.
