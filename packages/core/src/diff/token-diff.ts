import { diff_match_patch } from "diff-match-patch";
import { MergeclauseError } from "../errors.js";
import { PACKAGE_LIMITS } from "../ooxml/limits.js";

export interface TextHunk {
  op: "equal" | "insert" | "delete";
  text: string;
}

/**
 * Diff on word, whitespace, and punctuation tokens so a tracked change does not
 * start or end inside a word. A substitution that only adds or removes an affix
 * ("world" to "worlds") stays a character edit at that word boundary.
 */
export function diffText(before: string, after: string): TextHunk[] {
  if (before === after) return before.length > 0 ? [{ op: "equal", text: before }] : [];
  const tokenHunks = diffTokens(before, after);
  return refineSubstitutions(tokenHunks);
}

function diffTokens(before: string, after: string): TextHunk[] {
  const left = tokenize(before);
  const right = tokenize(after);
  const vocab = new Map<string, number>();
  const reverse: string[] = [];
  const encode = (tokens: readonly string[]): string => {
    let encoded = "";
    for (const token of tokens) {
      let id = vocab.get(token);
      if (id === undefined) {
        id = vocab.size;
        if (id >= PACKAGE_LIMITS.maxUniqueTokens) {
          throw new MergeclauseError(`text has more than ${PACKAGE_LIMITS.maxUniqueTokens} distinct tokens`, 3, "invalid");
        }
        vocab.set(token, id);
        reverse[id] = token;
      }
      encoded += tokenChar(id);
    }
    return encoded;
  };
  const engine = new diff_match_patch();
  const diffs = engine.diff_main(encode(left), encode(right), false);
  // Tokens are single code points, so semantic cleanup can replace a short
  // equality trapped between larger edits with one whole-phrase replacement.
  // CJK and other scripts without spaces are already one character per token;
  // cleanup would glue a one-character edit back into a whole-paragraph replacement.
  if (!IDEOGRAPH.test(before) && !IDEOGRAPH.test(after)) engine.diff_cleanupSemantic(diffs);
  const hunks: TextHunk[] = [];
  for (const [op, chunk] of diffs) {
    let text = "";
    for (const char of chunk) {
      text += reverse[tokenId(char)] ?? "";
    }
    if (!text) continue;
    pushHunk(hunks, { op: opToKind(op), text });
  }
  return hunks;
}

function refineSubstitutions(hunks: readonly TextHunk[]): TextHunk[] {
  const out: TextHunk[] = [];
  for (let index = 0; index < hunks.length; index += 1) {
    const current = hunks[index];
    const next = hunks[index + 1];
    if (!current) continue;
    if (current.op === "delete" && next?.op === "insert") {
      const fine = boundarySafeCharDiff(current.text, next.text);
      if (fine) {
        for (const hunk of fine) pushHunk(out, hunk);
        index += 1;
        continue;
      }
    }
    if (current.op === "insert" && next?.op === "delete") {
      const fine = boundarySafeCharDiff(next.text, current.text);
      if (fine) {
        for (const hunk of fine) pushHunk(out, hunk);
        index += 1;
        continue;
      }
    }
    pushHunk(out, current);
  }
  return out;
}

/** Character diff of one substitution, kept only when every base edge is a word boundary. */
function boundarySafeCharDiff(before: string, after: string): TextHunk[] | undefined {
  const engine = new diff_match_patch();
  const raw = engine.diff_main(before, after);
  engine.diff_cleanupSemantic(raw);
  const hunks: TextHunk[] = [];
  for (const [op, text] of raw) {
    if (!text) continue;
    pushHunk(hunks, { op: opToKind(op), text });
  }
  let pos = 0;
  for (const hunk of hunks) {
    if (hunk.op === "insert") continue;
    if (!isWordBoundary(before, pos) || !isWordBoundary(before, pos + hunk.text.length)) return undefined;
    pos += hunk.text.length;
  }
  if (pos !== before.length) return undefined;
  return hunks;
}

function pushHunk(out: TextHunk[], hunk: TextHunk): void {
  if (!hunk.text) return;
  const prev = out[out.length - 1];
  if (prev && prev.op === hunk.op) prev.text += hunk.text;
  else out.push({ op: hunk.op, text: hunk.text });
}

/** One BMP scalar per token. The surrogate block is skipped so a token cannot be split. */
function tokenChar(id: number): string {
  let code = 0x100 + id;
  if (code >= 0xd800) code += 0x800;
  if (code > 0xffff) throw new MergeclauseError(`text has more than ${PACKAGE_LIMITS.maxUniqueTokens} distinct tokens`, 3, "invalid");
  return String.fromCharCode(code);
}

function tokenId(char: string): number {
  let code = char.charCodeAt(0);
  if (code >= 0xe000) code -= 0x800;
  return code - 0x100;
}

function opToKind(op: number): TextHunk["op"] {
  switch (op) {
    case 0:
      return "equal";
    case 1:
      return "insert";
    case -1:
      return "delete";
    default:
      return "equal";
  }
}

const IDEOGRAPH =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

function tokenize(value: string): string[] {
  return (
    value.match(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]|[\p{L}\p{N}]+|\s+|[^\s\p{L}\p{N}]/gu,
    ) ?? []
  );
}

function isWordBoundary(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return true;
  return !(isWordChar(text[index - 1] ?? "") && isWordChar(text[index] ?? ""));
}

function isWordChar(char: string): boolean {
  return /[\p{L}\p{N}]/u.test(char);
}
