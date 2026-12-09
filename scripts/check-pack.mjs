import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) {
  process.stderr.write("usage: node scripts/check-pack.mjs <pack-dir>\n");
  process.exit(1);
}

const tarballs = readdirSync(dir).filter((name) => name.endsWith(".tgz")).sort();
const expected = ["mergeclause-0.1.0.tgz", "mergeclause-core-0.1.0.tgz", "mergeclause-mcp-0.1.0.tgz"];
if (tarballs.join("\n") !== expected.join("\n")) {
  throw new Error(`expected ${expected.join(", ")}, got ${tarballs.join(", ")}`);
}

const banned = ["torture-tests/", "fixtures/", ".env", "node_modules/", ".git/", "secrets"];

for (const name of tarballs) {
  const list = execFileSync("tar", ["-tzf", join(dir, name)], { encoding: "utf8" })
    .trim()
    .split("\n");
  process.stdout.write(`${name}\n${list.map((line) => `  ${line}`).join("\n")}\n`);
  for (const entry of list) {
    for (const token of banned) {
      if (entry.includes(token)) throw new Error(`${name} contains ${entry}`);
    }
    if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) throw new Error(`${name} contains source ${entry}`);
  }
  for (const required of ["package/dist/", "package/LICENSE", "package/README.md", "package/package.json"]) {
    if (!list.some((entry) => entry === required || entry.startsWith(required))) {
      throw new Error(`${name} is missing ${required}`);
    }
  }
  const packed = execFileSync("tar", ["-xOf", join(dir, name), "package/package.json"], { encoding: "utf8" });
  const manifest = JSON.parse(packed);
  const deps = JSON.stringify(manifest.dependencies ?? {});
  if (deps.includes("workspace:")) throw new Error(`${name} still depends on workspace:`);
  if (name.startsWith("mergeclause-0.1.0")) {
    if (manifest.bin?.mergeclause !== "./dist/index.js") throw new Error("bin is not ./dist/index.js");
    const bin = execFileSync("tar", ["-xOf", join(dir, name), "package/dist/index.js"], { encoding: "utf8" });
    if (!bin.startsWith("#!/usr/bin/env node")) throw new Error("dist/index.js is missing the node shebang");
  }
  if (name.startsWith("mergeclause-mcp-")) {
    if (manifest.bin?.["mergeclause-mcp"] !== "./dist/bin.js") throw new Error("mcp bin is not ./dist/bin.js");
    const bin = execFileSync("tar", ["-xOf", join(dir, name), "package/dist/bin.js"], { encoding: "utf8" });
    if (!bin.startsWith("#!/usr/bin/env node")) throw new Error("dist/bin.js is missing the node shebang");
  }
}

process.stdout.write("pack contents ok\n");
