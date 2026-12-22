import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) {
  process.stderr.write("usage: node scripts/check-pack.mjs <pack-dir>\n");
  process.exit(1);
}

const tarballs = readdirSync(dir).filter((name) => name.endsWith(".tgz")).sort();
const expected = ["cli", "core", "mcp"].map((pkg) => {
  const path = new URL(`../packages/${pkg}/package.json`, import.meta.url);
  const { name, version } = JSON.parse(readFileSync(path, "utf8"));
  return `${name}-${version}.tgz`;
}).sort();
if (tarballs.join("\n") !== expected.join("\n")) {
  throw new Error(`expected ${expected.join(", ")}, got ${tarballs.join(", ")}`);
}

const bannedSegments = new Set(["torture-tests", "fixtures", "corpus", "test", "tests", "__tests__", "node_modules", ".git"]);
const commercial = readFileSync(new URL("../COMMERCIAL_LICENSE.md", import.meta.url));

for (const name of tarballs) {
  const tarballPath = join(dir, name);
  const list = execFileSync("tar", ["-tzf", tarballPath], { encoding: "utf8" }).trim().split("\n");
  const bytes = statSync(tarballPath).size;
  process.stdout.write(`${name} ${list.length} files ${bytes} bytes\n`);
  process.stdout.write(`${list.map((line) => `  ${line}`).join("\n")}\n`);
  for (const entry of list) {
    const parts = entry.split("/");
    for (const part of parts) {
      if (bannedSegments.has(part)) throw new Error(`${name} contains ${entry}`);
      if (part === ".env" || part.startsWith(".env.")) throw new Error(`${name} contains ${entry}`);
      if (part.toLowerCase().includes("secret")) throw new Error(`${name} contains ${entry}`);
    }
    if (entry.endsWith(".map")) throw new Error(`${name} contains source map ${entry}`);
    if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) throw new Error(`${name} contains source ${entry}`);
  }
  for (const required of [
    "package/dist/",
    "package/LICENSE",
    "package/COMMERCIAL_LICENSE.md",
    "package/README.md",
    "package/package.json",
  ]) {
    if (!list.some((entry) => entry === required || entry.startsWith(required))) {
      throw new Error(`${name} is missing ${required}`);
    }
  }
  const packedLicense = execFileSync("tar", ["-xOf", tarballPath, "package/LICENSE"]);
  if (!packedLicense.includes("GNU AFFERO GENERAL PUBLIC LICENSE")) {
    throw new Error(`${name} LICENSE is not the AGPL`);
  }
  const packedCommercial = execFileSync("tar", ["-xOf", tarballPath, "package/COMMERCIAL_LICENSE.md"]);
  if (!packedCommercial.equals(commercial)) throw new Error(`${name} COMMERCIAL_LICENSE.md does not match the repository file`);

  const manifest = JSON.parse(execFileSync("tar", ["-xOf", tarballPath, "package/package.json"], { encoding: "utf8" }));
  if (name !== `${manifest.name}-${manifest.version}.tgz`) throw new Error(`${name} does not match its manifest`);
  const deps = JSON.stringify(manifest.dependencies ?? {});
  if (deps.includes("workspace:")) throw new Error(`${name} still depends on workspace:`);
  if (manifest.engines?.node !== ">=22") throw new Error(`${name} engines.node is ${manifest.engines?.node}, expected >=22`);
  const exported = manifest.exports?.["."];
  if (exported?.types !== "./dist/index.d.ts" || exported?.import !== "./dist/index.js") {
    throw new Error(`${name} exports are ${JSON.stringify(manifest.exports)}`);
  }
  if (manifest.license !== "AGPL-3.0-only") throw new Error(`${name} license field is ${manifest.license}`);
  if (manifest.name === "mergeclause") {
    if (manifest.bin?.mergeclause !== "./dist/index.js") throw new Error("bin is not ./dist/index.js");
    const bin = execFileSync("tar", ["-xOf", tarballPath, "package/dist/index.js"], { encoding: "utf8" });
    if (!bin.startsWith("#!/usr/bin/env node")) throw new Error("dist/index.js is missing the node shebang");
  }
  if (manifest.name === "mergeclause-mcp") {
    if (manifest.bin?.["mergeclause-mcp"] !== "./dist/bin.js") throw new Error("mcp bin is not ./dist/bin.js");
    const bin = execFileSync("tar", ["-xOf", tarballPath, "package/dist/bin.js"], { encoding: "utf8" });
    if (!bin.startsWith("#!/usr/bin/env node")) throw new Error("dist/bin.js is missing the node shebang");
  }
}

process.stdout.write("pack contents ok\n");
