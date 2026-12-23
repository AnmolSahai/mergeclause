#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { Command, CommanderError } from "commander";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  MergeclauseError,
  PRODUCT_SLUG,
  PRODUCT_VERSION,
  STORE_DIR,
  blameFile,
  commitPaths,
  conflictsExitCode,
  formatMergeConflicts,
  formatBlame,
  formatLog,
  formatSemanticDiff,
  formatViolations,
  initRepo,
  lintFile,
  licenseStatus,
  mergeFiles,
  plainDocumentText,
  type ResolutionChoice,
  readLog,
  listRevisionReport,
  semanticDiffFiles,
  traceFiles,
  writeRevisedCopy,
} from "mergeclause-core";
import { DEFAULT_HTTP_HOST, serveHttp, serveStdio } from "mergeclause-mcp";

export interface Io {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
}

const defaultIo: Io = {
  stdout: (chunk) => {
    process.stdout.write(chunk);
  },
  stderr: (chunk) => {
    process.stderr.write(chunk);
  },
};

export async function main(argv: string[], io: Io = defaultIo): Promise<number> {
  let exitCode = 0;
  const program = new Command();
  program.exitOverride();
  program.name(PRODUCT_SLUG).description("Git-style version control for Word and PDF contracts").version(PRODUCT_VERSION);

  program
    .command("init")
    .description(`Create a ${STORE_DIR} repository`)
    .action(async () => {
      const store = await initRepo(process.cwd());
      io.stdout(`initialized ${store}\n`);
    });

  program
    .command("commit")
    .description("Store a content-addressed snapshot of one or more contracts")
    .requiredOption("-m, --message <message>")
    .option("--author <author>", "commit author", PRODUCT_SLUG)
    .argument("<files...>")
    .action(async (files: string[], opts: { message: string; author: string }) => {
      const entry = await commitPaths(process.cwd(), { message: opts.message, author: opts.author, files });
      io.stdout(`${entry.hash.slice(0, 12)} ${entry.message}\n`);
    });

  program
    .command("log")
    .description("Print the commit DAG from HEAD")
    .option("--json")
    .action(async (opts: { json?: boolean }) => {
      const entries = await readLog(process.cwd());
      io.stdout(opts.json ? `${JSON.stringify(entries, null, 2)}\n` : `${formatLog(entries)}\n`);
    });

  program
    .command("blame")
    .description("Attribute each clause to the commit that introduced its current text")
    .argument("<file>")
    .option("--json")
    .action(async (file: string, opts: { json?: boolean }) => {
      const entries = await blameFile(process.cwd(), file);
      io.stdout(opts.json ? `${JSON.stringify(entries, null, 2)}\n` : `${formatBlame(entries)}\n`);
    });

  program
    .command("diff")
    .description("Diff two .docx or .pdf contracts")
    .argument("<left>")
    .argument("<right>")
    .option("--semantic", "classify legal changes and suppress formatting and renumbering noise (default)")
    .option("--literal", "report every clause text change, including renumbering")
    .option("--json")
    .action(async (left: string, right: string, opts: { semantic?: boolean; literal?: boolean; json?: boolean }) => {
      const diff = await semanticDiffFiles(left, right, !opts.literal);
      io.stdout(opts.json ? `${JSON.stringify(diff, null, 2)}\n` : `${formatSemanticDiff(diff)}\n`);
      void opts.semantic;
    });

  program
    .command("merge")
    .description("Three-way merge base/left/right into tracked changes")
    .requiredOption("--base <file>")
    .requiredOption("--left <file>")
    .requiredOption("--right <file>")
    .requiredOption("--out <file>")
    .option("--left-author <name>", "author on left-side revisions", "Left")
    .option("--right-author <name>", "author on right-side revisions", "Right")
    .option("--conflicts <file>", "where to write conflicts.json", "conflicts.json")
    .option(
      "--resolution <id=choice>",
      "resolve one conflict as left, right, or base (repeat for each id)",
      (value: string, previous: string[]) => {
        previous.push(value);
        return previous;
      },
      [] as string[],
    )
    .action(
      async (opts: {
        base: string;
        left: string;
        right: string;
        out: string;
        leftAuthor: string;
        rightAuthor: string;
        conflicts: string;
        resolution: string[];
      }) => {
        const resolutions = parseResolutions(opts.resolution);
        const result = await mergeFiles({
          basePath: opts.base,
          leftPath: opts.left,
          rightPath: opts.right,
          outPath: opts.out,
          conflictsPath: opts.conflicts,
          leftAuthor: opts.leftAuthor,
          rightAuthor: opts.rightAuthor,
          ...(Object.keys(resolutions).length > 0 ? { resolutions } : {}),
        });
        io.stdout(`${result.conflicts.length} conflict(s) -> ${opts.out}\n`);
        const summary = formatMergeConflicts(result.conflicts);
        if (summary) io.stdout(`${summary}\n`);
        for (const warning of result.warnings) io.stderr(`warning: ${warning}\n`);
        exitCode = conflictsExitCode(result);
      },
    );

  program
    .command("text")
    .description("Print the accepted or rejected text of a redlined .docx")
    .argument("<file>")
    .option("--accepted", "text as if every revision were accepted")
    .option("--rejected", "text as if every revision were rejected")
    .action(async (file: string, opts: { accepted?: boolean; rejected?: boolean }) => {
      if (opts.accepted === opts.rejected) {
        throw new MergeclauseError("pass exactly one of --accepted or --rejected", 3, "usage");
      }
      const text = await plainDocumentText(file, opts.accepted ? "accepted" : "rejected");
      io.stdout(`${text}\n`);
    });

  program
    .command("revisions")
    .description("List tracked changes with author, date, type, and location")
    .argument("<file>")
    .option("--json")
    .action(async (file: string, opts: { json?: boolean }) => {
      const report = await listRevisionReport(file);
      if (opts.json) {
        io.stdout(`${JSON.stringify(report, null, 2)}\n`);
        return;
      }
      io.stdout(`${report.counts.total ?? 0} revision(s)\n`);
      for (const revision of report.revisions) {
        const where = revision.paraId ? ` para ${revision.paraId}` : "";
        io.stdout(`${revision.type}\t${revision.author}\t${revision.date ?? ""}\t${revision.part}${where}\t${revision.text}\n`);
      }
    });

  program
    .command("accept")
    .description("Accept every tracked change, or only those by one author")
    .argument("<file>")
    .requiredOption("--out <file>")
    .option("--author <name>")
    .action(async (file: string, opts: { out: string; author?: string }) => {
      await writeRevisedCopy(file, opts.out, "accept", opts.author);
      io.stdout(`accepted -> ${opts.out}\n`);
    });

  program
    .command("reject")
    .description("Reject every tracked change, or only those by one author")
    .argument("<file>")
    .requiredOption("--out <file>")
    .option("--author <name>")
    .action(async (file: string, opts: { out: string; author?: string }) => {
      await writeRevisedCopy(file, opts.out, "reject", opts.author);
      io.stdout(`rejected -> ${opts.out}\n`);
    });

  program
    .command("trace")
    .description("Report accepted text in a merge that is not traceable to base, left, or right")
    .requiredOption("--base <file>")
    .requiredOption("--left <file>")
    .requiredOption("--right <file>")
    .requiredOption("--merged <file>")
    .option("--json")
    .action(async (opts: { base: string; left: string; right: string; merged: string; json?: boolean }) => {
      const issues = await traceFiles(opts.base, opts.left, opts.right, opts.merged);
      io.stdout(opts.json ? `${JSON.stringify({ issues }, null, 2)}\n` : issues.map((issue) => `${issue.paraId ?? "?"} ${issue.reason}`).join("\n") + (issues.length ? "\n" : "no untraceable text\n"));
      if (issues.length > 0) exitCode = 1;
    });

  program
    .command("check")
    .description("Lint a contract against a YAML playbook")
    .requiredOption("--rules <file>")
    .argument("<file>")
    .option("--json")
    .action(async (file: string, opts: { rules: string; json?: boolean }) => {
      const violations = await lintFile(file, opts.rules);
      io.stdout(opts.json ? `${JSON.stringify({ violations }, null, 2)}\n` : `${formatViolations(violations)}\n`);
      if (violations.length > 0) exitCode = 1;
    });

  program
    .command("mcp")
    .description("Serve the contract tools over MCP stdio, or streamable HTTP with --http")
    .option("--http", "serve streamable HTTP instead of stdio")
    .option("--port <port>", "HTTP port", process.env.PORT ?? "8787")
    .option("--host <host>", "HTTP host (set MERGECLAUSE_MCP_TOKEN beyond localhost)", process.env.HOST ?? DEFAULT_HTTP_HOST)
    .action(async (opts: { http?: boolean; port: string; host: string }) => {
      if (!opts.http) {
        await serveStdio();
        return;
      }
      const port = Number(opts.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new MergeclauseError(`invalid port ${opts.port}`, 3, "usage");
      }
      const token = process.env.MERGECLAUSE_MCP_TOKEN;
      await serveHttp({
        host: opts.host,
        port,
        token: token && token.length > 0 ? token : undefined,
      });
    });

  // Public JWKs live only in packages/core/src/license-keys.ts (LICENSE_PUBLIC_KEYS).
  program
    .command("license")
    .description("Show Community or commercial license status. Does not block or change any other command.")
    .argument("[verify]", "pass verify for the same check")
    .option("--online", "POST the key to https://mergeclause.com/api/license/verify and show active, past_due, canceled, or unknown")
    .option("--json", "print JSON")
    .action(async (verify: string | undefined, opts: { online?: boolean; json?: boolean }) => {
      if (verify !== undefined && verify !== "verify") {
        throw new MergeclauseError(`unknown license command ${verify}`, 3, "usage");
      }
      const status = await licenseStatus({ online: opts.online === true });
      io.stdout(opts.json ? `${JSON.stringify(status, null, 2)}\n` : `${status.message}\n`);
      exitCode = status.exitCode;
    });

  try {
    await program.parseAsync(argv, { from: "user" });
  } catch (error) {
    if (error instanceof MergeclauseError) {
      io.stderr(`${error.message}\n`);
      return error.exitCode;
    }
    if (error instanceof CommanderError) {
      if (error.code === "commander.helpDisplayed" || error.exitCode === 0) return 0;
      io.stderr(`${error.message}\n`);
      return 3;
    }
    throw error;
  }
  return exitCode;
}

/** pnpm exposes the bin through a symlink. import.meta.url is the real file. */
function parseResolutions(values: readonly string[]): Record<string, ResolutionChoice> {
  const map: Record<string, ResolutionChoice> = {};
  for (const value of values) {
    const match = /^([^=]+)=(left|right|base)$/u.exec(value.trim());
    const id = match?.[1]?.trim();
    const choice = match?.[2];
    if (!id || !choice) {
      throw new MergeclauseError(`resolution must be id=left, id=right, or id=base, got ${value}`, 3, "usage");
    }
    map[id] = resolutionChoice(choice);
  }
  return map;
}

function resolutionChoice(value: string): ResolutionChoice {
  switch (value) {
    case "left":
    case "right":
    case "base":
      return value;
    default:
      throw new MergeclauseError(`resolution must be id=left, id=right, or id=base, got ${value}`, 3, "usage");
  }
}

function isDirectInvocation(): boolean {
  const argvPath = process.argv[1];
  if (!argvPath) return false;
  try {
    return realpathSync(argvPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return pathToFileURL(argvPath).href === import.meta.url;
  }
}

const invokedDirectly = isDirectInvocation();
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${message}\n`);
      process.exitCode = 3;
    },
  );
}
