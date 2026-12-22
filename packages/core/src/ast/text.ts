const LIGATURES: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
};

const NUMBER_WORDS: Record<string, string> = {
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
  thirty: "30",
  forty: "40",
  fifty: "50",
  sixty: "60",
  seventy: "70",
  eighty: "80",
  ninety: "90",
  hundred: "100",
  thousand: "1000",
};

const NEGATIONS = new Set(["not", "no", "never", "without", "cannot"]);

const WORD_PATTERN = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join("|")})\\b`, "gi");

export function expandLigatures(input: string): string {
  return input.replace(/[\uFB00-\uFB06]/g, (char) => LIGATURES[char] ?? char);
}

/** Comparison key: ligatures expanded, soft hyphens removed, whitespace collapsed. */
export function canonicalCompareText(input: string): string {
  return expandLigatures(input.replace(/\u00AD/g, "")).replace(/\s+/g, " ").trim();
}

export function cleanExtractedText(input: string): string {
  return canonicalCompareText(input);
}

export function numericValues(text: string): string[] {
  const values = new Set<string>();
  for (const match of text.matchAll(/\b(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\b/g)) {
    values.add(String(Number(match[0].replaceAll(",", ""))));
  }
  for (const match of text.matchAll(WORD_PATTERN)) {
    const word = match[1]?.toLowerCase();
    const value = word ? NUMBER_WORDS[word] : undefined;
    if (value) values.add(value);
  }
  return [...values].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
}

export function negationTokens(text: string): string[] {
  const words = text.toLowerCase().match(/\b[a-z']+\b/g) ?? [];
  return words.filter((word) => NEGATIONS.has(word));
}

export function sameSequence(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

export function stripCrossRefTargets(text: string): string {
  return text.replace(
    /\b(Section|Clause|Article|Schedule|Exhibit|§)\s+\d+(?:\.\d+)*(?:\([a-z0-9]+\))*/gi,
    "$1",
  );
}
