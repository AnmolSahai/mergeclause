import { formatLabel } from "../ast/numbering.js";
import type { NumberToken, Numbering } from "../ast/schema.js";

interface LevelDef {
  start: number;
  fmt: string;
}

/**
 * Numbering derived from `w:numPr` and `word/numbering.xml`.
 * Paragraphs whose visible text already carries a label are left to the text parser.
 * A missing numbering part yields no labels.
 */
export function listNumberingForParagraphs(
  paragraphs: readonly string[],
  numberingXml: string | undefined,
): Array<Numbering | undefined> {
  if (!numberingXml) return paragraphs.map(() => undefined);
  const defs = parseNumbering(numberingXml);
  const counters = new Map<string, number[]>();
  return paragraphs.map((paragraph) => numberingAt(paragraph, defs, counters));
}

function numberingAt(
  paragraphXml: string,
  defs: ReadonlyMap<string, LevelDef[]>,
  counters: Map<string, number[]>,
): Numbering | undefined {
  const ref = readNumPr(paragraphXml);
  if (!ref) return undefined;
  const levels = defs.get(ref.numId);
  const own = levels?.[ref.ilvl];
  if (!levels || !own) return undefined;
  let state = counters.get(ref.numId);
  if (!state) {
    state = initialCounters(levels);
    counters.set(ref.numId, state);
  }
  while (state.length <= ref.ilvl) state.push(-1);
  for (let index = ref.ilvl + 1; index < state.length; index += 1) {
    state[index] = (levels[index]?.start ?? 1) - 1;
  }
  state[ref.ilvl] = (state[ref.ilvl] ?? -1) + 1;
  const value = state[ref.ilvl] ?? 0;
  if (!tokenFor(own.fmt, value)) return undefined;
  const tokens = tokensFor(levels, state, ref.ilvl);
  if (tokens.length === 0) return undefined;
  return { label: formatLabel(tokens), tokens, inherited: false };
}

function readNumPr(paragraphXml: string): { ilvl: number; numId: string } | undefined {
  const match = /<w:numPr\b[^>]*>([\s\S]*?)<\/w:numPr>/.exec(paragraphXml);
  const body = match?.[1];
  if (!body) return undefined;
  const numId = /<w:numId\b[^>]*w:val="(\d+)"/.exec(body)?.[1];
  if (!numId || numId === "0") return undefined;
  const ilvl = /<w:ilvl\b[^>]*w:val="(\d+)"/.exec(body)?.[1];
  return { ilvl: ilvl ? Number(ilvl) : 0, numId };
}

function parseNumbering(xml: string): Map<string, LevelDef[]> {
  const abstracts = new Map<string, LevelDef[]>();
  const abstractRe = /<w:abstractNum\b[^>]*w:abstractNumId="([^"]+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g;
  let match: RegExpExecArray | null;
  while ((match = abstractRe.exec(xml))) {
    abstracts.set(match[1] ?? "", parseLevels(match[2] ?? ""));
  }
  const nums = new Map<string, LevelDef[]>();
  const numRe = /<w:num\b[^>]*w:numId="([^"]+)"[^>]*>([\s\S]*?)<\/w:num>/g;
  while ((match = numRe.exec(xml))) {
    const body = match[2] ?? "";
    const abstractId = /<w:abstractNumId\b[^>]*w:val="([^"]+)"/.exec(body)?.[1];
    const base = abstractId ? abstracts.get(abstractId) : undefined;
    if (!base) continue;
    nums.set(match[1] ?? "", applyOverrides(base, body));
  }
  return nums;
}

function parseLevels(xml: string): LevelDef[] {
  const levels: LevelDef[] = [];
  const re = /<w:lvl\b[^>]*w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvl>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml))) {
    levels[Number(match[1])] = parseLevel(match[2] ?? "");
  }
  return levels;
}

function parseLevel(xml: string): LevelDef {
  const start = /<w:start\b[^>]*w:val="(\d+)"/.exec(xml);
  const fmt = /<w:numFmt\b[^>]*w:val="([^"]+)"/.exec(xml);
  return { start: start ? Number(start[1]) : 0, fmt: fmt?.[1] ?? "decimal" };
}

function applyOverrides(base: readonly LevelDef[], numXml: string): LevelDef[] {
  const levels: LevelDef[] = [];
  for (let index = 0; index < base.length; index += 1) {
    const level = base[index];
    if (level) levels[index] = { ...level };
  }
  const re = /<w:lvlOverride\b[^>]*w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvlOverride>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(numXml))) {
    const ilvl = Number(match[1]);
    const body = match[2] ?? "";
    const nested = /<w:lvl\b[^>]*>([\s\S]*?)<\/w:lvl>/.exec(body);
    if (nested?.[1]) levels[ilvl] = parseLevel(nested[1]);
    const startOverride = /<w:startOverride\b[^>]*w:val="(\d+)"/.exec(body);
    const current = levels[ilvl] ?? { start: 0, fmt: "decimal" };
    if (startOverride) levels[ilvl] = { ...current, start: Number(startOverride[1]) };
  }
  return levels;
}

function initialCounters(levels: readonly LevelDef[]): number[] {
  const counters: number[] = [];
  for (let index = 0; index < levels.length; index += 1) {
    counters.push((levels[index]?.start ?? 0) - 1);
  }
  return counters;
}

function tokensFor(levels: readonly LevelDef[], values: readonly number[], ilvl: number): NumberToken[] {
  const tokens: NumberToken[] = [];
  for (let index = 0; index <= ilvl; index += 1) {
    const level = levels[index];
    const value = values[index];
    if (!level || value === undefined) continue;
    const token = tokenFor(level.fmt, value);
    if (token) tokens.push(token);
  }
  return tokens;
}

function tokenFor(fmt: string, value: number): NumberToken | undefined {
  if (value < 1) return undefined;
  switch (fmt) {
    case "decimal":
    case "decimalZero":
      return { kind: "decimal", raw: String(value) };
    case "lowerLetter":
      return { kind: "alpha", raw: alpha(value) };
    case "upperLetter":
      return { kind: "alpha", raw: alpha(value).toUpperCase() };
    case "lowerRoman":
      return { kind: "roman", raw: roman(value) };
    case "upperRoman":
      return { kind: "roman", raw: roman(value).toUpperCase() };
    default:
      return undefined;
  }
}

function alpha(value: number): string {
  let n = value;
  let out = "";
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function roman(value: number): string {
  const glyphs: Array<[number, string]> = [
    [1000, "m"],
    [900, "cm"],
    [500, "d"],
    [400, "cd"],
    [100, "c"],
    [90, "xc"],
    [50, "l"],
    [40, "xl"],
    [10, "x"],
    [9, "ix"],
    [5, "v"],
    [4, "iv"],
    [1, "i"],
  ];
  let n = value;
  let out = "";
  for (const [unit, glyph] of glyphs) {
    while (n >= unit) {
      out += glyph;
      n -= unit;
    }
  }
  return out;
}
