# Contributing to mergeclause

Contributions require a Contributor License Agreement. Dual licensing (AGPL-3.0 for open source, plus a commercial license that is either paid or the free Community license) is impossible to maintain if inbound patches stay solely under the AGPL.

The agreement is `CLA.md`. Opening a pull request means you agree to it for every contribution in that request. Do not send patches you cannot license that way.

What we merge:

- Engine, CLI, MCP, tests, and docs for the contract diff, merge, lint, and repository store.
- Synthetic fixtures only. Do not add real client documents, matter files, or secrets.
- Dependencies whose license is MIT, Apache-2.0, BSD, ISC, or another clearly permissive SPDX license. The CI license check rejects copyleft dependencies.

Run `pnpm install`, `pnpm test`, and `pnpm run typecheck` before sending a change. `pnpm run word-gate` needs the .NET 8 SDK and LibreOffice.
