import type { Clause } from "../ast/schema.js";
import { canonicalCompareText } from "../ast/text.js";

export interface Alignment {
  left?: Clause;
  right?: Clause;
  method: "paraId" | "shingle" | "left-only" | "right-only";
  score: number;
  moved: boolean;
}

const SHINGLE_SIZE = 3;
const MATCH_THRESHOLD = 0.42;

export function alignClauses(left: readonly Clause[], right: readonly Clause[]): Alignment[] {
  const usedRight = new Set<number>();
  const pairs: Alignment[] = [];
  const unmatchedLeft: Clause[] = [];

  for (const clause of left) {
    if (!clause.paraId) {
      unmatchedLeft.push(clause);
      continue;
    }
    const index = right.findIndex((candidate, candidateIndex) => !usedRight.has(candidateIndex) && candidate.paraId === clause.paraId);
    if (index < 0) {
      unmatchedLeft.push(clause);
      continue;
    }
    usedRight.add(index);
    const match = right[index]!;
    pairs.push({
      left: clause,
      right: match,
      method: "paraId",
      score: 1,
      moved: clause.index !== match.index,
    });
  }

  const shingleCache = new Map<string, Set<string>>();
  const shinglesOf = (clause: Clause): Set<string> => {
    const cached = shingleCache.get(clause.id);
    if (cached) return cached;
    const built = shingles(canonicalCompareText(clause.body));
    shingleCache.set(clause.id, built);
    return built;
  };

  const remainingRight = right.map((clause, index) => ({ clause, index })).filter((entry) => !usedRight.has(entry.index));
  const candidates: Array<{ leftIndex: number; rightIndex: number; score: number }> = [];
  unmatchedLeft.forEach((clause, leftIndex) => {
    const leftBody = canonicalCompareText(clause.body);
    const leftShingles = shinglesOf(clause);
    for (const entry of remainingRight) {
      const rightBody = canonicalCompareText(entry.clause.body);
      let score = jaccard(leftShingles, shinglesOf(entry.clause));
      if (leftBody.length > 0 && leftBody === rightBody) score = 1;
      if (score >= MATCH_THRESHOLD) candidates.push({ leftIndex, rightIndex: entry.index, score });
    }
  });
  candidates.sort((a, b) => b.score - a.score || a.leftIndex - b.leftIndex || a.rightIndex - b.rightIndex);

  const usedLeft = new Set<number>();
  for (const candidate of candidates) {
    if (usedLeft.has(candidate.leftIndex) || usedRight.has(candidate.rightIndex)) continue;
    usedLeft.add(candidate.leftIndex);
    usedRight.add(candidate.rightIndex);
    const leftClause = unmatchedLeft[candidate.leftIndex]!;
    const rightClause = right[candidate.rightIndex]!;
    pairs.push({
      left: leftClause,
      right: rightClause,
      method: "shingle",
      score: candidate.score,
      moved: leftClause.index !== rightClause.index,
    });
  }

  unmatchedLeft.forEach((clause, index) => {
    if (!usedLeft.has(index)) pairs.push({ left: clause, method: "left-only", score: 0, moved: false });
  });
  right.forEach((clause, index) => {
    if (!usedRight.has(index)) pairs.push({ right: clause, method: "right-only", score: 0, moved: false });
  });

  pairs.sort((a, b) => alignmentIndex(a) - alignmentIndex(b) || (a.right?.index ?? 0) - (b.right?.index ?? 0));
  return pairs;
}

function alignmentIndex(alignment: Alignment): number {
  return alignment.left?.index ?? 1_000_000 + (alignment.right?.index ?? 0);
}

export function shingles(text: string, size = SHINGLE_SIZE): Set<string> {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return new Set();
  if (words.length < size) return new Set([words.join(" ")]);
  const grams = new Set<string>();
  for (let index = 0; index <= words.length - size; index += 1) {
    grams.add(words.slice(index, index + size).join(" "));
  }
  return grams;
}

export function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 && right.size === 0) return 0;
  let intersection = 0;
  for (const value of left) if (right.has(value)) intersection += 1;
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}
