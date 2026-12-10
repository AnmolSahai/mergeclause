# Contributing to mergeclause

mergeclause is dual licensed. Users of the public repository receive contributions under the AGPL-3.0 in [LICENSE](LICENSE). The maintainer, Anmol Sahai, receives them under the individual [Contributor License Agreement](CLA.md), which includes the right to sublicense and to relicense, commercial terms included. The free Community license and the paid commercial license are those other terms. See [COMMUNITY_LICENSE.md](COMMUNITY_LICENSE.md) and [COMMERCIAL_LICENSE.md](COMMERCIAL_LICENSE.md).

The CLA is a draft pending attorney review. Read it before you send a patch.

## Contributor License Agreement

Opening a pull request is an offer to contribute under [CLA.md](CLA.md). The recorded signature is a comment on the pull request.

The check looks at the GitHub account on each commit, the author account when GitHub has linked one, otherwise the committer account. That account signs by commenting on the pull request. The comment body is this sentence and nothing else:

```text
I have read the CLA Document and I hereby sign the CLA
```

Post it from the same GitHub account that authored the commits. The workflow starts only when the comment body is exactly that sentence. A later pull request from the same account reuses the stored signature.

If the check does not update after you comment, add a second comment whose body is exactly:

```text
recheck
```

The workflow stores signatures in `signatures/version1/cla.json` on the `cla-signatures` branch of this repository. The CLA Assistant Lite action writes that file with the workflow's `GITHUB_TOKEN`. There is no personal access token. The `cla-signatures` branch is not protected, because a protected branch would reject that commit. Do not edit the signature file by hand.

The workflow runs on `pull_request_target` and on `issue_comment`. The job's only step is the pinned action, which uses the GitHub API. The workflow has no checkout step. The action is [contributor-assistant/github-action](https://github.com/contributor-assistant/github-action) v2.6.1, commit `ca4a40a7d1004f18d9960b404b97e5f30a505a08`. That repository is archived. The release declares `runs.using: node20`. Hosted runners execute it on Node.js 24 and may print a deprecation warning.

After the pull request is merged, the action locks the conversation so the signature comment stays in the record.

These accounts are allowlisted and are not asked to sign:

| Account | Why |
| --- | --- |
| `AnmolSahai` | Maintainer and copyright holder. |
| `dependabot[bot]` | Dependency update bot. It cannot post the signature comment. |
| `cursor[bot]` | Cursor GitHub App. Automations and service-account runs open pull requests as this account. |
| `cursoragent` | GitHub account behind cloud-agent commits (`Cursor Agent <cursoragent@cursor.com>`). |

A pull request whose commits are only from an allowlisted account is not asked to sign. Anyone else signs, including a pull request you open yourself when the commits are authored by your GitHub account.

[CLA.md](CLA.md) is an individual agreement. A corporate contributor license agreement can come later. If your employer or a client owns the work, contribute only if you have permission to grant the licenses yourself. Section 5 and section 11 of the CLA are that representation.

## Development setup

Node.js 22 or newer, and pnpm 10.33.4 (`packageManager` in [package.json](package.json)).

```bash
git clone https://github.com/AnmolSahai/mergeclause.git
cd mergeclause
pnpm install
pnpm build
pnpm generate-fixtures
```

`pnpm install` installs the workspace. `pnpm build` writes `packages/cli/dist/index.js`, and `pnpm exec mergeclause` runs that file. `pnpm generate-fixtures` writes synthetic contracts under `torture-tests/fixtures/`. Those fixtures are gitignored. Case 09 is already in the repository.

## Tests

Run these before you open a pull request:

```bash
pnpm test
pnpm run typecheck
pnpm run license-check
```

`pnpm test` generates fixtures in a temp directory and runs the cases, including the Cloudflare Worker tests. `pnpm run typecheck` builds the packages and typechecks the CLI and the Worker. `pnpm run license-check` rejects a dependency whose license is not a permitted permissive SPDX license.

`pnpm run word-gate` needs the .NET 8 SDK and LibreOffice Writer. It validates merged `.docx` files with the Open XML SDK and round-trips them through LibreOffice. CI runs it. Microsoft Word does not run in CI.

`pnpm run bench:02` measures the semantic diff on case 02. CI runs that too.

## Pull requests

Branch from `main`. Keep the change focused. The pull request template asks you to describe the change, how you tested it, and to confirm you can agree to the CLA. The template checkbox is a reminder. The signature is the comment above.

CI runs the license check, typecheck, tests, word gate, benchmark, and a pack of the published tarballs. A green run is the bar for review.

What we merge:

- Engine, CLI, MCP, tests, and docs for the contract diff, merge, lint, and repository store.
- Synthetic fixtures only. Do not add real client documents, matter files, or secrets.
- Dependencies whose license is MIT, Apache-2.0, BSD, ISC, or another clearly permissive SPDX license. The license check rejects copyleft dependencies.

## Security

Report a vulnerability in private. [SECURITY.md](SECURITY.md) points at GitHub private vulnerability reporting. If that form is unavailable, email hello@mergeclause.com and say that it is a security report. Do not file a public issue for a security report.
