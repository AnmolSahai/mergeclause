import { execFileSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const lockDir = join(tmpdir(), "mergeclause-ooxml-validate.lock");

/** One `dotnet run` at a time. Parallel test files otherwise share the Release output and fail the build. */
export async function validateDocx(files: readonly string[]): Promise<string> {
  if (files.length === 0) return "";
  await acquire();
  try {
    const dotnet = process.env.DOTNET_ROOT ? join(process.env.DOTNET_ROOT, "dotnet") : "dotnet";
    return execFileSync(dotnet, ["run", "--project", "tools/ooxml-validate", "-c", "Release", "--", ...files], {
      encoding: "utf8",
    });
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
}

async function acquire(): Promise<void> {
  const started = Date.now();
  for (;;) {
    try {
      await mkdir(lockDir);
      return;
    } catch {
      if (Date.now() - started > 180_000) throw new Error("timed out waiting for the Open XML validator");
      await delay(250);
    }
  }
}
