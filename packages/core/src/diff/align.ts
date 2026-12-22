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
export const ALIGN_MATCH_THRESHOLD = 0.42;

export function alignClauses(left: readonly Clause[], right: readonly Clause[]): Alignment[] {
  const usedRight = new Set<number>();
  const pairs: Alignment[] = [];
  const unmatchedLeft: Clause[] = [];
  const paraBuckets = new Map<string, number[]>();
  right.forEach((clause, index) => {
    if (!clause.paraId) return;
    const bucket = paraBuckets.get(clause.paraId);
    if (bucket) bucket.push(index);
    else paraBuckets.set(clause.paraId, [index]);
  });
  const paraCursor = new Map<string, number>();

  for (const clause of left) {
    if (!clause.paraId) {
      unmatchedLeft.push(clause);
      continue;
    }
    const bucket = paraBuckets.get(clause.paraId);
    const cursor = paraCursor.get(clause.paraId) ?? 0;
    const index = bucket?.[cursor];
    if (index === undefined) {
      unmatchedLeft.push(clause);
      continue;
    }
    paraCursor.set(clause.paraId, cursor + 1);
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

  // Fallback IDs such as p0 are local to a document. Two clauses with that
  // ID can contain completely different text after an insertion or deletion.
  const shingleCache = new Map<Clause, Set<string>>();
  const shinglesOf = (clause: Clause): Set<string> => {
    const cached = shingleCache.get(clause);
    if (cached) return cached;
    const built = shingles(canonicalCompareText(clause.body));
    shingleCache.set(clause, built);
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
      if (leftBody === rightBody) score = 1;
      else if (sharesPrefix(leftBody, rightBody)) score = Math.max(score, 0.85);
      else if (
        score < ALIGN_MATCH_THRESHOLD && !clause.paraId && !entry.clause.paraId &&
        clause.source === entry.clause.source && clause.index === entry.clause.index
      ) {
        // One changed number can break every three-word shingle in a short
        // clause. Use single words as a fallback, below exact matches.
        score = Math.min(0.8, jaccard(shingles(leftBody, 1), shingles(rightBody, 1)));
      }
      if (clause.slot && entry.clause.slot && clause.slot !== entry.clause.slot) continue;
      if (score >= ALIGN_MATCH_THRESHOLD) candidates.push({ leftIndex, rightIndex: entry.index, score });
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
  assignMoves(pairs);
  return pairs;
}

/**
 * A paragraph is moved only when its order among matched paragraphs changes.
 * Inserting or deleting a neighbor shifts indexes and is not a move.
 */
function assignMoves(pairs: Alignment[]): void {
  const matched = pairs.filter((pair) => pair.left && pair.right);
  const ordered = [...matched].sort((a, b) => (a.left?.index ?? 0) - (b.left?.index ?? 0) || (a.right?.index ?? 0) - (b.right?.index ?? 0));
  const keep = longestIncreasing(ordered.map((pair) => pair.right?.index ?? 0));
  ordered.forEach((pair, index) => {
    pair.moved = !keep.has(index);
  });
  for (const pair of pairs) {
    if (!pair.left || !pair.right) pair.moved = false;
  }
}

function longestIncreasing(values: readonly number[]): Set<number> {
  const previous = new Array<number>(values.length).fill(-1);
  const tails: number[] = [];
  for (let index = 0; index < values.length; index += 1) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const tail = tails[mid] ?? 0;
      if ((values[tail] ?? 0) < (values[index] ?? 0)) low = mid + 1;
      else high = mid;
    }
    if (low > 0) previous[index] = tails[low - 1] ?? -1;
    tails[low] = index;
  }
  const keep = new Set<number>();
  let cursor = tails[tails.length - 1];
  while (cursor !== undefined && cursor >= 0) {
    keep.add(cursor);
    const next = previous[cursor] ?? -1;
    if (next < 0) break;
    cursor = next;
  }
  return keep;
}

function sharesPrefix(left: string, right: string): boolean {
  if (left.length < 8 || right.length < 8) return false;
  const shorter = left.length < right.length ? left : right;
  const longer = shorter === left ? right : left;
  return longer.startsWith(shorter) && shorter.length / longer.length >= 0.45;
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
