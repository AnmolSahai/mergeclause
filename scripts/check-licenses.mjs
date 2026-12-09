import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ALLOWED = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  // Permissive zlib license. pdfjs-dist pulls pako as MIT AND Zlib.
  "Zlib",
  // Public-domain dedication. youch (miniflare) pulls @speed-highlight/core.
  "CC0-1.0",
]);

// libvips is LGPL-3.0-or-later. It is a native library of sharp, which miniflare
// uses. sharp is only a devDependency of the private mergeclause-workers package
// (wrangler and the Vitest plugin). It is not a dependency of the published
// packages, the Docker image, or the Worker bundle.
function devToolException(name) {
  return name.startsWith("@img/sharp-libvips-");
}

const COPYLEFT = /(^|[^A-Z])(AGPL|GPL|LGPL|SSPL|EUPL|OSL|CPAL|MPL|EPL|CDDL|CECILL|RPL|BUSL)([^A-Z]|$)/i;

const root = process.cwd();
const store = join(root, "node_modules/.pnpm");
const failures = [];
const seen = new Set();

for (const entry of readdirSync(store)) {
  const modules = join(store, entry, "node_modules");
  let names;
  try {
    names = readdirSync(modules);
  } catch {
    continue;
  }
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const packageDir = name.startsWith("@") ? join(modules, name) : modules;
    const packageNames = name.startsWith("@") ? readdirSync(packageDir).map((child) => join(name, child)) : [name];
    for (const packageName of packageNames) {
      const dir = name.startsWith("@") ? join(modules, packageName) : join(modules, packageName);
      const manifestPath = join(dir, "package.json");
      let manifest;
      try {
        if (!statSync(manifestPath).isFile()) continue;
        manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      } catch {
        continue;
      }
      if (typeof manifest.name !== "string" || manifest.name === "mergeclause" || manifest.name.startsWith("mergeclause-")) continue;
      if (devToolException(manifest.name)) continue;
      const id = `${manifest.name}@${manifest.version ?? "?"}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const license = licenseOf(manifest);
      if (!license) {
        failures.push(`${id} has no license`);
        continue;
      }
      if (!expressionAllowed(license)) {
        failures.push(`${id} license ${license} is not an allowed permissive license`);
      }
    }
  }
}

if (failures.length > 0) {
  console.error(failures.sort().join("\n"));
  console.error(`${failures.length} license check failure(s)`);
  process.exit(1);
}

console.log(`license check passed (${seen.size} packages; copyleft rejected, permissive SPDX only)`);

function licenseOf(manifest) {
  if (typeof manifest.license === "string") return manifest.license.trim();
  if (manifest.license && typeof manifest.license.type === "string") return manifest.license.type.trim();
  if (Array.isArray(manifest.licenses) && manifest.licenses.length > 0) {
    return manifest.licenses
      .map((entry) => (typeof entry === "string" ? entry : entry.type))
      .filter(Boolean)
      .join(" OR ");
  }
  return "";
}

function expressionAllowed(expression) {
  const trimmed = expression.trim();
  if (COPYLEFT.test(trimmed) && !hasPermissiveChoice(trimmed)) return false;
  return hasPermissiveChoice(trimmed);
}

function hasPermissiveChoice(expression) {
  const orParts = splitTop(expression, "OR");
  if (orParts.length > 1) return orParts.some((part) => hasPermissiveChoice(part));
  const andParts = splitTop(expression, "AND");
  if (andParts.length > 1) return andParts.every((part) => hasPermissiveChoice(part));
  let atom = expression.trim();
  if (atom.startsWith("(") && atom.endsWith(")")) return hasPermissiveChoice(atom.slice(1, -1));
  const withClause = atom.match(/^(.*?)\s+WITH\s+[A-Za-z0-9.-]+$/);
  if (withClause?.[1]) atom = withClause[1].trim();
  return ALLOWED.has(atom);
}

function splitTop(expression, keyword) {
  const parts = [];
  let depth = 0;
  let current = "";
  const tokens = expression.split(/\s+/);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    depth += countChar(token, "(") - countChar(token, ")");
    if (depth === 0 && token === keyword) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current = `${current} ${token}`.trim();
  }
  if (current.trim()) parts.push(current.trim());
  return parts.length > 1 ? parts : [expression.trim()];
}

function countChar(value, char) {
  return [...value].filter((item) => item === char).length;
}
