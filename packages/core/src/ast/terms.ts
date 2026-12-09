import type { CrossRef, CrossRefKind, Definition } from "./schema.js";

const REF_RE = /\b(Section|Clause|Article|Schedule|Exhibit|§)\s+(\d+(?:\.\d+)*(?:\([a-z0-9]+\))*)/gi;
const DEF_RE =
  /(?:[“"]([A-Z][A-Za-z0-9]*(?:\s+[A-Z][A-Za-z0-9]*)*)[”"]|\b([A-Z][A-Za-z0-9]*(?:\s+[A-Z][A-Za-z0-9]*)*))\s+means\s+([^.]*)/g;
const PHRASE_RE = /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\b/g;
const WORD_RE = /\b([A-Z][a-z]{2,})\b/g;

export function extractCrossRefs(text: string): CrossRef[] {
  const refs: CrossRef[] = [];
  for (const match of text.matchAll(REF_RE)) {
    const kindRaw = match[1] ?? "";
    const target = match[2] ?? "";
    if (!target) continue;
    refs.push({ kind: normalizeKind(kindRaw), target, raw: match[0] });
  }
  return refs;
}

function normalizeKind(kind: string): CrossRefKind {
  switch (kind.toLowerCase()) {
    case "section":
      return "Section";
    case "clause":
      return "Clause";
    case "article":
      return "Article";
    case "schedule":
      return "Schedule";
    case "exhibit":
      return "Exhibit";
    case "§":
      return "§";
    default:
      return "Section";
  }
}

export function extractDefinitions(text: string): Definition[] {
  const defs: Definition[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(DEF_RE)) {
    const term = (match[1] ?? match[2] ?? "").trim();
    const definition = (match[3] ?? "").trim();
    if (!term || seen.has(term)) continue;
    seen.add(term);
    defs.push({ term, definition });
  }
  return defs;
}

export interface CapitalizedUse {
  term: string;
  index: number;
  sentenceInitial: boolean;
  multi: boolean;
}

export function extractCapitalizedUses(text: string): CapitalizedUse[] {
  const found: CapitalizedUse[] = [];
  for (const match of text.matchAll(PHRASE_RE)) {
    const term = match[1];
    if (!term) continue;
    const index = match.index ?? 0;
    found.push({ term, index, sentenceInitial: isSentenceInitial(text, index), multi: true });
  }
  for (const match of text.matchAll(WORD_RE)) {
    const term = match[1];
    if (!term) continue;
    const index = match.index ?? 0;
    const insidePhrase = found.some((use) => use.multi && index >= use.index && index < use.index + use.term.length);
    if (insidePhrase) continue;
    found.push({ term, index, sentenceInitial: isSentenceInitial(text, index), multi: false });
  }
  return found;
}

function isSentenceInitial(text: string, index: number): boolean {
  const before = text.slice(0, index).trimEnd();
  if (before.length === 0) return true;
  return /[.!?]["”']?$/.test(before);
}

export function neutralizeCrossRefs(text: string, labelToStable: ReadonlyMap<string, string>): string {
  return text.replace(REF_RE, (raw, kind: string, target: string) => {
    const stable = labelToStable.get(target);
    return stable ? `${kind} #${stable}` : raw;
  });
}
