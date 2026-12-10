import { diffText } from "../diff/token-diff.js";

export interface AttributedHunk {
  op: "equal" | "insert" | "delete";
  text: string;
  author?: string;
}

export interface SentenceConflict {
  base: string;
  left: string;
  right: string;
}

export interface SentencePlan {
  /** True when the paragraph must stay a conflict and keep the base wording. */
  conflict: boolean;
  /** True when at least one sentence can take a single side without overlapping the other. */
  hasEdits: boolean;
  hunks: AttributedHunk[];
  conflicts: SentenceConflict[];
  /** Accepted text this plan would show. Conflict sentences stay on the base wording. */
  predicted: string;
}

/**
 * Sentence granularity for a three-way text merge.
 *
 * Same-sentence edits that are not identical are a conflict. The base sentence
 * is kept and flagged. We do not splice words from both sides into one sentence:
 * that is how other redline tools invented "two hundred and fifty percent".
 * Edits to different sentences in the same paragraph are applied independently.
 * If the two sides do not even have the same sentence count, the whole paragraph
 * is a conflict rather than a guess.
 */
export function planSentenceMerge(
  base: string,
  left: string,
  right: string,
  leftAuthor: string,
  rightAuthor: string,
): SentencePlan {
  const baseSentences = splitSentences(base);
  const leftSentences = splitSentences(left);
  const rightSentences = splitSentences(right);
  if (baseSentences.length !== leftSentences.length || baseSentences.length !== rightSentences.length) {
    return {
      conflict: true,
      hasEdits: false,
      hunks: base.length > 0 ? [{ op: "equal", text: base }] : [],
      conflicts: [{ base, left, right }],
      predicted: base,
    };
  }
  const hunks: AttributedHunk[] = [];
  const conflicts: SentenceConflict[] = [];
  let predicted = "";
  for (let index = 0; index < baseSentences.length; index += 1) {
    const baseSentence = baseSentences[index] ?? "";
    const leftSentence = leftSentences[index] ?? "";
    const rightSentence = rightSentences[index] ?? "";
    if (leftSentence === rightSentence) {
      if (leftSentence !== baseSentence) hunks.push(...attribute(baseSentence, leftSentence, leftAuthor));
      else if (baseSentence) hunks.push({ op: "equal", text: baseSentence });
      predicted += leftSentence;
      continue;
    }
    if (leftSentence === baseSentence) {
      hunks.push(...attribute(baseSentence, rightSentence, rightAuthor));
      predicted += rightSentence;
      continue;
    }
    if (rightSentence === baseSentence) {
      hunks.push(...attribute(baseSentence, leftSentence, leftAuthor));
      predicted += leftSentence;
      continue;
    }
    conflicts.push({ base: baseSentence, left: leftSentence, right: rightSentence });
    if (baseSentence) hunks.push({ op: "equal", text: baseSentence });
    predicted += baseSentence;
  }
  return {
    conflict: conflicts.length > 0,
    hasEdits: hunks.some((hunk) => hunk.op !== "equal"),
    hunks: mergeAdjacent(hunks),
    conflicts,
    predicted,
  };
}

export function splitSentences(text: string): string[] {
  if (text.length === 0) return [];
  const sentences: string[] = [];
  let start = 0;
  const boundary = /[。！？]|[.!?](?=\s+\p{Lu})/gu;
  for (const match of text.matchAll(boundary)) {
    const at = match.index ?? 0;
    let end = at + match[0].length;
    while (end < text.length && /\s/u.test(text[end] ?? "")) end += 1;
    if (end <= start) continue;
    sentences.push(text.slice(start, end));
    start = end;
  }
  if (start < text.length) sentences.push(text.slice(start));
  else if (sentences.length === 0) sentences.push(text);
  return sentences;
}

function attribute(before: string, after: string, author: string): AttributedHunk[] {
  return diffText(before, after).map((hunk) => ({
    op: hunk.op,
    text: hunk.text,
    ...(hunk.op === "equal" ? {} : { author }),
  }));
}

function mergeAdjacent(hunks: readonly AttributedHunk[]): AttributedHunk[] {
  const out: AttributedHunk[] = [];
  for (const hunk of hunks) {
    if (!hunk.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.op === hunk.op && prev.author === hunk.author) prev.text += hunk.text;
    else out.push({ ...hunk });
  }
  return out;
}
