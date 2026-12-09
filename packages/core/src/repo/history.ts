import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { alignClauses } from "../diff/align.js";
import { stripRawXml, type DocumentAst } from "../ast/schema.js";
import { canonicalCompareText } from "../ast/text.js";
import { MergeclauseError } from "../errors.js";
import { LEGACY_STORE_DIR, PRODUCT_SLUG, PRODUCT_VERSION, STORE_DIR } from "../product.js";
import { parseFile } from "../parsers/parse.js";
import { readHead, readObject, repoRoot, writeHeadRef, writeObject } from "./store.js";

export interface CommitObject {
  type: "commit";
  parent: string | null;
  tree: string;
  author: string;
  message: string;
  timestamp: string;
}

export interface TreeObject {
  type: "tree";
  entries: Array<{ path: string; blob: string; ast: string }>;
}

export interface LogEntry {
  hash: string;
  author: string;
  message: string;
  timestamp: string;
  parent: string | null;
}

export interface BlameEntry {
  hash: string;
  author: string;
  message: string;
  timestamp: string;
  path: string;
  paraId?: string;
  text: string;
}

export async function initRepo(dir: string): Promise<string> {
  const root = await repoRoot(dir);
  const storeName = basename(root);
  await mkdir(join(root, "objects"), { recursive: true });
  await mkdir(join(root, "refs", "heads"), { recursive: true });
  await writeFile(
    join(root, "config.json"),
    `${JSON.stringify({ storeVersion: 1, product: PRODUCT_SLUG, version: PRODUCT_VERSION, storeDir: storeName }, null, 2)}\n`,
  );
  const headPath = join(root, "HEAD");
  try {
    await readFile(headPath, "utf8");
  } catch {
    await writeFile(headPath, "ref: refs/heads/main\n");
  }
  return storeName;
}

export async function commitPaths(
  dir: string,
  options: { message: string; files: string[]; author?: string; timestamp?: string },
): Promise<LogEntry> {
  await assertRepo(dir);
  if (options.files.length === 0) throw new MergeclauseError("commit requires at least one file", 3, "usage");
  const entries: TreeObject["entries"] = [];
  for (const file of options.files) {
    const path = repoRelative(dir, file);
    const bytes = await readFile(resolve(dir, path));
    const ast = stripRawXml(await parseFile(resolve(dir, path)));
    const blob = await writeObject(dir, { type: "blob", base64: Buffer.from(bytes).toString("base64") });
    const astHash = await writeObject(dir, { type: "ast", document: ast });
    entries.push({ path, blob, ast: astHash });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const parent = await readHead(dir);
  if (parent) {
    const previous = await readObject<CommitObject>(dir, parent);
    const previousTree = await readObject<TreeObject>(dir, previous.tree);
    const merged = new Map(previousTree.entries.map((entry) => [entry.path, entry]));
    for (const entry of entries) merged.set(entry.path, entry);
    entries.splice(0, entries.length, ...[...merged.values()].sort((a, b) => a.path.localeCompare(b.path)));
  }
  const tree = await writeObject(dir, { type: "tree", entries } satisfies TreeObject);
  const commit: CommitObject = {
    type: "commit",
    parent,
    tree,
    author: options.author ?? PRODUCT_SLUG,
    message: options.message,
    timestamp: options.timestamp ?? new Date().toISOString(),
  };
  const hash = await writeObject(dir, commit);
  await writeHeadRef(dir, hash);
  return { hash, author: commit.author, message: commit.message, timestamp: commit.timestamp, parent };
}

export async function readLog(dir: string): Promise<LogEntry[]> {
  await assertRepo(dir);
  const entries: LogEntry[] = [];
  let hash = await readHead(dir);
  const seen = new Set<string>();
  while (hash && !seen.has(hash)) {
    seen.add(hash);
    const commit = await readObject<CommitObject>(dir, hash);
    entries.push({ hash, author: commit.author, message: commit.message, timestamp: commit.timestamp, parent: commit.parent });
    hash = commit.parent;
  }
  return entries;
}

export async function blameFile(dir: string, file: string): Promise<BlameEntry[]> {
  await assertRepo(dir);
  const path = repoRelative(dir, file);
  const log = await readLog(dir);
  if (log.length === 0) throw new MergeclauseError("repository has no commits", 3, "usage");
  const asts = new Map<string, DocumentAst | undefined>();
  for (const entry of log) asts.set(entry.hash, await astAt(dir, entry.hash, path));
  const head = asts.get(log[0]!.hash);
  if (!head) throw new MergeclauseError(`${path} is not in HEAD`, 3, "usage");
  return head.clauses.map((clause) => {
    let origin = log[0]!;
    for (let index = 0; index < log.length - 1; index += 1) {
      const newer = log[index]!;
      const older = log[index + 1]!;
      const olderAst = asts.get(older.hash);
      if (!olderAst) {
        origin = newer;
        break;
      }
      const match = alignClauses(olderAst.clauses, [clause]).find((alignment) => alignment.right)?.left;
      if (!match || canonicalCompareText(match.body) !== canonicalCompareText(clause.body)) {
        origin = newer;
        break;
      }
      origin = older;
    }
    const blame: BlameEntry = {
      hash: origin.hash,
      author: origin.author,
      message: origin.message,
      timestamp: origin.timestamp,
      path: clause.path,
      text: clause.text,
    };
    if (clause.paraId) blame.paraId = clause.paraId;
    return blame;
  });
}

async function astAt(dir: string, hash: string, path: string): Promise<DocumentAst | undefined> {
  const commit = await readObject<CommitObject>(dir, hash);
  const tree = await readObject<TreeObject>(dir, commit.tree);
  const entry = tree.entries.find((item) => item.path === path);
  if (!entry) return undefined;
  const stored = await readObject<{ type: "ast"; document: DocumentAst }>(dir, entry.ast);
  return stored.document;
}

async function assertRepo(dir: string): Promise<void> {
  try {
    await readFile(join(await repoRoot(dir), "config.json"), "utf8");
  } catch {
    throw new MergeclauseError(
      `not a ${STORE_DIR} repository (an existing ${LEGACY_STORE_DIR} store is still read; run init)`,
      3,
      "usage",
    );
  }
}

function repoRelative(dir: string, file: string): string {
  const abs = resolve(dir, file);
  const rel = relative(resolve(dir), abs);
  if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) {
    throw new MergeclauseError(`${file} is outside the repository`, 3, "usage");
  }
  return rel.split(sep).join("/");
}

export function formatLog(entries: readonly LogEntry[]): string {
  if (entries.length === 0) return "no commits";
  return entries.map((entry) => `${entry.hash.slice(0, 12)} ${entry.timestamp} ${entry.message}`).join("\n");
}

export function formatBlame(entries: readonly BlameEntry[]): string {
  return entries.map((entry) => `${entry.hash.slice(0, 12)} ${entry.path} ${entry.text}`).join("\n");
}
