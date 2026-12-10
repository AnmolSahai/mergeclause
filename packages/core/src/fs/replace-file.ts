import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { MergeclauseError } from "../errors.js";

/**
 * Write `path`, replacing an existing file.
 * A temp file in the same directory keeps the replace on one volume.
 * Windows refuses to rename onto an existing file, so that case deletes the
 * destination and retries. A destination another program still has open fails
 * with a clear error instead of a raw EPERM.
 */
export async function replaceFile(path: string, data: Uint8Array | string): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.${basename(path)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temporary, data);
    await moveReplacing(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw lockError(error, path);
  }
}

async function moveReplacing(temporary: string, path: string): Promise<void> {
  try {
    await rename(temporary, path);
    return;
  } catch (error) {
    const code = errorCode(error);
    if (code !== "EPERM" && code !== "EEXIST" && code !== "EBUSY") throw error;
  }
  await rm(path, { force: true });
  await rename(temporary, path);
}

function lockError(error: unknown, path: string): Error {
  const code = errorCode(error);
  if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
    return new MergeclauseError(
      `cannot replace ${path} (${code}). Close any program that has the file open and run the command again.`,
      3,
      "invalid",
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") return error.code;
  return undefined;
}
