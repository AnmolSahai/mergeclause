import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const builtinPattern =
  /(?:from\s+|import\s*\(\s*|require\(\s*)["'](?:node:)?([a-z0-9_./-]+)["']|process\.getBuiltinModule\(\s*["']([a-z0-9_./-]+)["']\)/g;
const builtins = new Set([
  "assert",
  "async_hooks",
  "buffer",
  "child_process",
  "cluster",
  "console",
  "constants",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "domain",
  "events",
  "fs",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "path",
  "perf_hooks",
  "process",
  "punycode",
  "querystring",
  "readline",
  "repl",
  "stream",
  "string_decoder",
  "timers",
  "tls",
  "trace_events",
  "tty",
  "url",
  "util",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
  "zlib",
]);

function walkFiles(dir, acc) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (entry === "node_modules" || entry === "dist" || entry === "test" || entry === "tests") continue;
    const path = join(dir, entry);
    let info;
    try {
      info = statSync(path);
    } catch {
      continue;
    }
    if (info.isDirectory()) walkFiles(path, acc);
    else if (/\.(mjs|cjs|js|ts)$/.test(entry) && !entry.endsWith(".d.ts")) acc.push(path);
  }
  return acc;
}

function scanText(text, found) {
  builtinPattern.lastIndex = 0;
  let match;
  while ((match = builtinPattern.exec(text))) {
    const spec = (match[1] ?? match[2] ?? "").replace(/^node:/, "");
    const root = spec.split("/")[0];
    if (builtins.has(root)) found.add(root);
  }
  if (/\bBuffer\b/.test(text)) found.add("Buffer (global or node:buffer)");
}

function scanTree(dir) {
  const found = new Set();
  for (const file of walkFiles(dir, [])) {
    scanText(readFileSync(file, "utf8"), found);
  }
  return [...found].sort();
}

function productionDeps(manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const deps = { ...(manifest.dependencies ?? {}) };
  const optional = manifest.optionalDependencies ?? {};
  return { name: manifest.name, version: manifest.version, deps, optional };
}

function resolvePackage(fromManifest, name) {
  const require = createRequire(fromManifest);
  return dirname(require.resolve(`${name}/package.json`));
}

function walkDeps(manifestPath, seen, out) {
  const { deps, optional } = productionDeps(manifestPath);
  for (const [name, range] of Object.entries(deps)) {
    if (name.startsWith("mergeclause")) continue;
    let dir;
    try {
      dir = resolvePackage(manifestPath, name);
    } catch (error) {
      out.push({ name, range, error: error instanceof Error ? error.message : String(error) });
      continue;
    }
    const childManifest = join(dir, "package.json");
    const child = JSON.parse(readFileSync(childManifest, "utf8"));
    const id = `${child.name}@${child.version}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      name: child.name,
      version: child.version,
      from: range,
      optional: name in optional,
      license: child.license ?? null,
      builtins: scanTree(dir),
    });
    walkDeps(childManifest, seen, out);
  }
}

const sources = ["packages/core/src", "packages/mcp/src", "packages/cli/src"].map((rel) => ({
  path: rel,
  builtins: scanTree(join(repoRoot, rel)),
}));

const graphs = ["packages/core/package.json", "packages/mcp/package.json", "packages/cli/package.json"].map((rel) => {
  const found = [];
  walkDeps(join(repoRoot, rel), new Set(), found);
  return { package: rel, dependencies: found };
});

process.stdout.write(`${JSON.stringify({ sources, graphs }, null, 2)}\n`);
