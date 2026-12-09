import { diff_match_patch } from "diff-match-patch";

export interface TextHunk {
  op: "equal" | "insert" | "delete";
  text: string;
}

export function diffText(before: string, after: string): TextHunk[] {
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
        vocab.set(token, id);
        reverse[id] = token;
      }
      encoded += String.fromCodePoint(0x100 + id);
    }
    return encoded;
  };
  const encodedLeft = encode(left);
  const encodedRight = encode(right);
  const engine = new diff_match_patch();
  const diffs = engine.diff_main(encodedLeft, encodedRight, false);
  const hunks: TextHunk[] = [];
  for (const [op, chunk] of diffs) {
    let text = "";
    for (const char of chunk) {
      const id = (char.codePointAt(0) ?? 0x100) - 0x100;
      text += reverse[id] ?? "";
    }
    if (!text) continue;
    const kind = opToKind(op);
    const prev = hunks[hunks.length - 1];
    if (prev && prev.op === kind) prev.text += text;
    else hunks.push({ op: kind, text });
  }
  return hunks;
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

function tokenize(value: string): string[] {
  return value.split(/(\s+)/).filter((token) => token.length > 0);
}
