import { copyFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const destination = join(process.cwd(), "COMMERCIAL_LICENSE.md");

if (process.argv.includes("--clean")) {
  rmSync(destination, { force: true });
} else {
  copyFileSync(join(process.cwd(), "..", "..", "COMMERCIAL_LICENSE.md"), destination);
  // Source maps stay in dist for local debugging. They are not part of the published tarball.
  stripMaps(join(process.cwd(), "dist"));
}

function stripMaps(directory) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) stripMaps(path);
    else if (entry.name.endsWith(".map")) rmSync(path);
  }
}
