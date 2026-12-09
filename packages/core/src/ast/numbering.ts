import type { Numbering, NumberToken } from "./schema.js";

const ROMAN = new Set(
  "i ii iii iv v vi vii viii ix x xi xii xiii xiv xv xvi xvii xviii xix xx xxi xxii xxiii xxiv xxv xxvi xxvii xxviii xxix xxx".split(
    " ",
  ),
);

export interface ParsedPrefix {
  absolute: boolean;
  tokens: NumberToken[];
  /** Present for a relative marker such as "(i)" before it is classified. */
  relativeRaw?: string;
  prefixRaw: string;
  rest: string;
}

export function classifyParen(raw: string, previousParens: readonly NumberToken[]): "alpha" | "roman" {
  const lower = raw.toLowerCase();
  const romanWord = ROMAN.has(lower);
  const single = /^[a-z]$/.test(lower);
  if (!romanWord) return "alpha";
  if (!single) return "roman";
  const prev = [...previousParens].reverse().find((token) => token.kind === "alpha" || token.kind === "roman");
  if (prev?.kind === "alpha") {
    const next = String.fromCharCode(prev.raw.charCodeAt(0) + 1);
    if (next === lower) return "alpha";
  }
  if (prev?.kind === "roman") return "roman";
  return "roman";
}

export function formatLabel(tokens: readonly NumberToken[]): string {
  const decimal = tokens
    .filter((token) => token.kind === "decimal")
    .map((token) => token.raw)
    .join(".");
  const rest = tokens
    .filter((token) => token.kind !== "decimal")
    .map((token) => `(${token.raw})`)
    .join("");
  return `${decimal}${rest}`;
}

export function parseNumberPrefix(text: string): ParsedPrefix | undefined {
  const relative = /^\(([a-z]+)\)(?:[.)])?\s+/i.exec(text);
  if (relative?.[1]) {
    return {
      absolute: false,
      tokens: [],
      relativeRaw: relative[1].toLowerCase(),
      prefixRaw: text.slice(0, relative[0].length),
      rest: text.slice(relative[0].length),
    };
  }
  const multi = /^(\d+(?:\.\d+)+)((?:\([a-z]+\))*)(?:[.)])?\s+/i.exec(text);
  if (multi?.[1]) {
    return absolute(multi[1], multi[2] ?? "", text, multi[0].length);
  }
  const singleParen = /^(\d+)((?:\([a-z]+\))+)\s+/i.exec(text);
  if (singleParen?.[1]) {
    return absolute(singleParen[1], singleParen[2] ?? "", text, singleParen[0].length);
  }
  const dotted = /^(\d+)\.\s+/.exec(text);
  if (dotted?.[1]) {
    return {
      absolute: true,
      tokens: [{ kind: "decimal", raw: dotted[1] }],
      prefixRaw: text.slice(0, dotted[0].length),
      rest: text.slice(dotted[0].length),
    };
  }
  return undefined;
}

function absolute(decimal: string, groups: string, text: string, length: number): ParsedPrefix {
  const tokens = decimalTokens(decimal);
  tokens.push(...parenTokens(groups));
  return {
    absolute: true,
    tokens,
    prefixRaw: text.slice(0, length),
    rest: text.slice(length),
  };
}

function decimalTokens(decimal: string): NumberToken[] {
  return decimal
    .split(".")
    .filter((part) => part.length > 0)
    .map((raw) => ({ kind: "decimal", raw }));
}

function parenTokens(groups: string): NumberToken[] {
  const parts = [...groups.matchAll(/\(([a-z]+)\)/gi)].map((match) => match[1]!.toLowerCase());
  const tokens: NumberToken[] = [];
  for (const raw of parts) {
    tokens.push({ kind: classifyParen(raw, tokens), raw });
  }
  return tokens;
}

export interface NumberedText {
  prefixRaw: string;
  body: string;
  numbering?: Numbering;
}

export function assignNumbering(texts: readonly string[]): NumberedText[] {
  let stack: NumberToken[] = [];
  return texts.map((text) => {
    const parsed = parseNumberPrefix(text);
    if (!parsed) {
      return { prefixRaw: "", body: collapse(text) };
    }
    if (parsed.absolute) {
      stack = parsed.tokens;
      const numbering: Numbering = { label: formatLabel(stack), tokens: stack, inherited: false };
      return { prefixRaw: parsed.prefixRaw, body: collapse(parsed.rest), numbering };
    }
    const raw = parsed.relativeRaw ?? "";
    const kind = classifyParen(
      raw,
      stack.filter((token) => token.kind !== "decimal"),
    );
    stack = attachRelative(stack, { kind, raw });
    const numbering: Numbering = { label: formatLabel(stack), tokens: stack, inherited: true };
    return { prefixRaw: parsed.prefixRaw, body: collapse(parsed.rest), numbering };
  });
}

function attachRelative(stack: readonly NumberToken[], token: NumberToken): NumberToken[] {
  const next = [...stack];
  switch (token.kind) {
    case "alpha":
      while (next.length > 0) {
        const top = next[next.length - 1]!;
        if (top.kind === "alpha" || top.kind === "roman") next.pop();
        else break;
      }
      break;
    case "roman":
      while (next.length > 0 && next[next.length - 1]!.kind === "roman") next.pop();
      break;
    case "decimal":
      throw new Error("relative decimal markers are not attached to a stack");
    default: {
      const neverKind: never = token.kind;
      throw new Error(`unknown numbering kind ${neverKind}`);
    }
  }
  next.push(token);
  return next;
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
