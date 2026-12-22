import { spawn, execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const LOCAL_TOOLS = [
  "doc_accept_revisions",
  "doc_clause_blame",
  "doc_lint_playbook",
  "doc_list_revisions",
  "doc_read_text",
  "doc_reject_revisions",
  "doc_resolve_conflict",
  "doc_semantic_diff",
  "doc_three_way_merge",
  "doc_trace_merge",
  "license_status",
];

const execOpts = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 180000, windowsHide: true };

function quoteCmdArg(arg) {
  if (arg.length === 0) return '""';
  if (!/[\s"&|<>^]/.test(arg)) return arg;
  return `"${arg.replaceAll('"', '""')}"`;
}

function run(command, args, cwd) {
  if (process.platform === "win32") {
    const line = [command, ...args].map(quoteCmdArg).join(" ");
    return execFileAsync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", line], {
      ...execOpts,
      cwd,
      windowsVerbatimArguments: true,
    });
  }
  return execFileAsync(command, args, { ...execOpts, cwd });
}

function runNode(args, cwd) {
  return execFileAsync(process.execPath, args, { ...execOpts, cwd });
}

async function expectRun(command, args, cwd, ok = [0]) {
  try {
    const result = await run(command, args, cwd);
    return { code: 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } catch (error) {
    const code = exitCode(error);
    if (ok.includes(code)) return { code, stdout: outputOf(error, "stdout"), stderr: outputOf(error, "stderr") };
    const detail = `${outputOf(error, "stdout")}\n${outputOf(error, "stderr")}`.trim();
    throw new Error(`${command} ${args.join(" ")} exited ${code}\n${detail}`);
  }
}

async function expectNode(args, cwd, ok = [0]) {
  try {
    const result = await runNode(args, cwd);
    return { code: 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } catch (error) {
    const code = exitCode(error);
    if (ok.includes(code)) return { code, stdout: outputOf(error, "stdout"), stderr: outputOf(error, "stderr") };
    const detail = `${outputOf(error, "stdout")}\n${outputOf(error, "stderr")}`.trim();
    throw new Error(`node ${args.join(" ")} exited ${code}\n${detail}`);
  }
}

function exitCode(error) {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "number") return error.code;
  return 1;
}

function outputOf(error, key) {
  if (typeof error === "object" && error !== null && key in error && typeof error[key] === "string") return error[key];
  return "";
}

async function main() {
  const packDir = await mkdtemp(join(tmpdir(), "mergeclause-pack-"));
  const root = await mkdtemp(join(tmpdir(), "mergeclause pack smoke "));
  const installDir = join(root, "install");
  const samples = join(installDir, "Contract Samples");
  await mkdir(installDir, { recursive: true });

  for (const filter of ["mergeclause-core", "mergeclause-mcp", "mergeclause"]) {
    await run("pnpm", ["--filter", filter, "pack", "--pack-destination", packDir], repoRoot);
  }
  const packed = await runNode([join(repoRoot, "scripts", "check-pack.mjs"), packDir], repoRoot);
  process.stdout.write(packed.stdout);

  await run("npm", ["init", "-y"], installDir);
  // check-pack has verified the exact set of tarballs against the workspace manifests.
  const tarballs = (await readdir(packDir)).filter((name) => name.endsWith(".tgz")).map((name) => join(packDir, name));
  await run("npm", ["install", "--install-links", ...tarballs], installDir);
  await assertNoInstallScripts(join(installDir, "node_modules"));

  const version = await expectRun("npx", ["mergeclause", "--version"], installDir);
  const cliManifest = JSON.parse(await readFile(join(repoRoot, "packages", "cli", "package.json"), "utf8"));
  if (version.stdout.trim() !== cliManifest.version) throw new Error(`--version did not report ${cliManifest.version}\n${version.stdout}`);
  const help = await expectRun("npx", ["mergeclause", "--help"], installDir);
  for (const command of ["init", "commit", "log", "blame", "diff", "merge", "text", "revisions", "accept", "reject", "trace", "check", "mcp", "license"]) {
    if (!help.stdout.includes(command)) throw new Error(`--help is missing ${command}`);
  }

  const fixtures = join(repoRoot, "torture-tests", "fixtures");
  await mkdir(samples, { recursive: true });
  await copyFile(join(fixtures, "08-playbook", "clean.docx"), join(samples, "contract.docx"));
  await copyFile(join(fixtures, "02-sneaky-pdf-return", "return.pdf"), join(samples, "return.pdf"));
  await copyFile(join(fixtures, "01-parallel-tax-privacy", "base.docx"), join(samples, "base.docx"));
  await copyFile(join(fixtures, "01-parallel-tax-privacy", "tax.docx"), join(samples, "left.docx"));
  await copyFile(join(fixtures, "01-parallel-tax-privacy", "privacy.docx"), join(samples, "right.docx"));
  await copyFile(join(fixtures, "08-playbook", "violations.docx"), join(samples, "violations.docx"));
  const playbook = await readFile(join(repoRoot, "torture-tests", "playbook.yaml"), "utf8");
  await writeFile(join(samples, "playbook.yaml"), playbook.replaceAll("\r\n", "\n").replaceAll("\n", "\r\n"));

  const diff = await expectRun("npx", ["mergeclause", "diff", "contract.docx", "return.pdf", "--semantic"], samples);
  if (diff.code !== 0) throw new Error(`diff exited ${diff.code}`);
  const merge = await expectRun(
    "npx",
    ["mergeclause", "merge", "--base", "base.docx", "--left", "left.docx", "--right", "right.docx", "--out", "merged.docx"],
    samples,
  );
  if (merge.code !== 0) throw new Error(`merge exited ${merge.code}\n${merge.stdout}\n${merge.stderr}`);
  const overwrite = await expectRun(
    "npx",
    ["mergeclause", "merge", "--base", "base.docx", "--left", "left.docx", "--right", "right.docx", "--out", "merged.docx"],
    samples,
  );
  if (overwrite.code !== 0) throw new Error(`merge overwrite exited ${overwrite.code}\n${overwrite.stderr}`);
  const check = await expectRun("npx", ["mergeclause", "check", "--rules", "playbook.yaml", "contract.docx"], samples);
  if (check.code !== 0) throw new Error(`check exited ${check.code}\n${check.stdout}`);
  const violations = await expectRun("npx", ["mergeclause", "check", "--rules", "playbook.yaml", "violations.docx"], samples, [1]);
  if (violations.code !== 1 || !violations.stdout.includes("liability-months")) {
    throw new Error(`CRLF playbook did not report violations\n${violations.stdout}`);
  }

  const text = await expectRun("npx", ["mergeclause", "text", "merged.docx", "--accepted"], samples);
  if (!text.stdout.includes("Liability")) throw new Error(`text --accepted was empty or wrong\n${text.stdout}`);
  await expectRun("npx", ["mergeclause", "text", "merged.docx", "--rejected"], samples);
  const revisions = await expectRun("npx", ["mergeclause", "revisions", "merged.docx", "--json"], samples);
  const report = JSON.parse(revisions.stdout);
  if (!report.counts || report.counts.total < 1) throw new Error(`revisions did not list tracked changes\n${revisions.stdout}`);
  await expectRun("npx", ["mergeclause", "accept", "merged.docx", "--out", "accepted.docx"], samples);
  await expectRun("npx", ["mergeclause", "accept", "merged.docx", "--out", "accepted.docx"], samples);
  await expectRun("npx", ["mergeclause", "reject", "merged.docx", "--out", "rejected.docx", "--author", "Left"], samples);
  const trace = await expectRun(
    "npx",
    ["mergeclause", "trace", "--base", "base.docx", "--left", "left.docx", "--right", "right.docx", "--merged", "merged.docx", "--json"],
    samples,
  );
  const traced = JSON.parse(trace.stdout);
  if (!Array.isArray(traced.issues) || traced.issues.length !== 0) throw new Error(`trace reported ${JSON.stringify(traced)}`);

  const cli = join(installDir, "node_modules", "mergeclause", "dist", "index.js");
  const merged = join(samples, "merged.docx");
  const lockedOut = join(samples, "accepted locked.docx");
  const handle = await open(merged, "r");
  try {
    const locked = await expectNode([cli, "accept", merged, "--out", lockedOut], samples);
    if (locked.code !== 0) throw new Error(`accept while the source was open exited ${locked.code}`);
    const replaced = await expectNode([cli, "accept", merged, "--out", merged], samples);
    if (replaced.code !== 0) throw new Error(`overwrite of an open output exited ${replaced.code}\n${replaced.stderr}`);
  } finally {
    await handle.close();
  }
  const spaced = await expectNode(
    [cli, "reject", merged, "--out", join(samples, "rejected space.docx"), "--author", "Tax Counsel"],
    samples,
  );
  if (spaced.code !== 0) throw new Error(`path with a space failed\n${spaced.stderr}`);
  if (process.platform === "win32") {
    const backslash = `${samples}\\merged.docx`.replaceAll("/", "\\");
    const listed = await expectNode([cli, "revisions", backslash, "--json"], samples);
    if (!listed.stdout.includes("total")) throw new Error(`backslash path failed\n${listed.stderr}`);
  }

  await assertMcp(cli, merged);
  await rm(root, { recursive: true, force: true });
  await rm(packDir, { recursive: true, force: true });
  process.stdout.write("pack install smoke ok\n");
}

async function assertNoInstallScripts(nodeModules) {
  const hits = [];
  const seen = new Set();
  async function walk(dir) {
    let real;
    try {
      real = realpathSync(dir);
    } catch {
      return;
    }
    if (seen.has(real)) return;
    seen.add(real);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
      if (code === "ENOTDIR" || code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name === ".bin") continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory() || entry.isSymbolicLink()) await walk(path);
      else if (entry.name === "package.json") inspectScripts(path, hits);
    }
  }
  await walk(nodeModules);
  if (hits.length > 0) throw new Error(`dependency install scripts:\n${hits.join("\n")}`);
  process.stdout.write("clean install has no preinstall/install/postinstall scripts\n");
}

function inspectScripts(path, hits) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return;
  }
  const scripts = manifest.scripts ?? {};
  for (const key of ["preinstall", "install", "postinstall"]) {
    if (typeof scripts[key] === "string") hits.push(`${manifest.name}@${manifest.version} ${key}: ${scripts[key]}`);
  }
}

async function assertMcp(cli, docPath) {
  const child = spawn(process.execPath, [cli, "mcp"], { stdio: ["pipe", "pipe", "pipe"] });
  const framer = createFramer();
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf8");
  });
  child.stdout.on("data", (chunk) => framer.push(chunk));
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code));
  });
  try {
    send(child, { jsonrpc: "2.0", id: 1, method: "initialize", params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "pack-smoke", version: "0.1.0" },
    } });
    const initialized = await waitForId(framer, 1, () => stderr);
    if (initialized.error) throw new Error(JSON.stringify(initialized.error));
    send(child, { jsonrpc: "2.0", method: "notifications/initialized" });
    send(child, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const listed = await waitForId(framer, 2, () => stderr);
    const names = (listed.result?.tools ?? []).map((tool) => tool.name).sort();
    if (names.join("\n") !== [...LOCAL_TOOLS].sort().join("\n")) {
      throw new Error(`tools/list returned ${names.join(", ")}`);
    }
    send(child, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "doc_read_text", arguments: { docPath, view: "accepted" } },
    });
    const called = await waitForId(framer, 3, () => stderr);
    const text = JSON.stringify(called.result ?? called.error);
    if (!text.includes("Liability")) throw new Error(`doc_read_text returned ${text}\n${stderr}`);
  } finally {
    child.kill();
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 2000))]);
  }
}

function send(child, message) {
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

function createFramer() {
  let buffer = "";
  const messages = [];
  return {
    messages,
    push(chunk) {
      buffer += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line.trim().length > 0) messages.push(JSON.parse(line));
        newline = buffer.indexOf("\n");
      }
    },
  };
}

function waitForId(framer, id, stderr) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const found = framer.messages.find((message) => message.id === id);
      if (found) {
        clearInterval(timer);
        resolve(found);
        return;
      }
      if (Date.now() - started > 20000) {
        clearInterval(timer);
        reject(new Error(`timed out waiting for MCP response ${id}\n${stderr()}\n${JSON.stringify(framer.messages)}`));
      }
    }, 20);
  });
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
