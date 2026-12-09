import { createHash } from "node:crypto";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LEGACY_STORE_DIR, STORE_DIR } from "../product.js";

/** Prefer `.mergeclause`. Fall back to an existing `.docgit` store. */
export async function resolveStoreDirName(dir: string): Promise<string> {
  if (await pathExists(join(dir, STORE_DIR))) return STORE_DIR;
  if (await pathExists(join(dir, LEGACY_STORE_DIR))) return LEGACY_STORE_DIR;
  return STORE_DIR;
}

export async function repoRoot(dir: string): Promise<string> {
  return join(dir, await resolveStoreDirName(dir));
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

export function hashJson(value: unknown): string {
  return createHash("sha256").update(stableStringify(value)).digest("hex");
}

export async function writeObject(dir: string, body: unknown): Promise<string> {
  const json = stableStringify(body);
  const hash = createHash("sha256").update(json).digest("hex");
  const folder = join(await repoRoot(dir), "objects", hash.slice(0, 2));
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, hash.slice(2)), json, "utf8");
  return hash;
}

export async function readObject<T>(dir: string, hash: string): Promise<T> {
  const json = await readFile(join(await repoRoot(dir), "objects", hash.slice(0, 2), hash.slice(2)), "utf8");
  return JSON.parse(json) as T;
}

export async function readHead(dir: string): Promise<string | null> {
  const root = await repoRoot(dir);
  const headPath = join(root, "HEAD");
  let head: string;
  try {
    head = await readFile(headPath, "utf8");
  } catch {
    return null;
  }
  const trimmed = head.trim();
  if (trimmed.startsWith("ref: ")) {
    const ref = trimmed.slice("ref: ".length).trim();
    try {
      const target = (await readFile(join(root, ref), "utf8")).trim();
      return target.length > 0 ? target : null;
    } catch {
      return null;
    }
  }
  return trimmed.length > 0 ? trimmed : null;
}

export async function writeHeadRef(dir: string, hash: string): Promise<void> {
  const root = await repoRoot(dir);
  const head = await readFile(join(root, "HEAD"), "utf8");
  const trimmed = head.trim();
  const ref = trimmed.startsWith("ref: ") ? trimmed.slice("ref: ".length).trim() : "refs/heads/main";
  const refPath = join(root, ref);
  await mkdir(join(refPath, ".."), { recursive: true });
  await writeFile(refPath, `${hash}\n`, "utf8");
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
