import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { DocumentAst } from "../ast/schema.js";
import { extractCapitalizedUses } from "../ast/terms.js";
import { numericValues } from "../ast/text.js";
import { MergeclauseError } from "../errors.js";
import { parseFile } from "../parsers/parse.js";

const STOP_TERMS = new Set([
  "The",
  "This",
  "That",
  "These",
  "Those",
  "Any",
  "All",
  "Each",
  "Both",
  "If",
  "When",
  "Where",
  "While",
  "For",
  "And",
  "But",
  "Nor",
  "Not",
  "See",
  "Also",
  "Section",
  "Clause",
  "Article",
  "Schedule",
  "Exhibit",
  "Appendix",
  "Page",
]);

export const PlaybookSchema = z.object({
  version: z.literal(1),
  locked_clauses: z
    .array(
      z.object({
        id: z.string(),
        match: z.string(),
        must_contain: z.string(),
      }),
    )
    .default([]),
  numeric_caps: z
    .array(
      z.object({
        id: z.string(),
        match: z.string(),
        max: z.number(),
        unit: z.string().optional(),
      }),
    )
    .default([]),
  undefined_capitalized_terms: z.boolean().default(false),
  dangling_cross_references: z.boolean().default(false),
  term_allowlist: z.array(z.string()).default([]),
});

export type Playbook = z.infer<typeof PlaybookSchema>;

export interface LintViolation {
  ruleId: string;
  path: string;
  message: string;
}

export function parsePlaybook(raw: string): Playbook {
  let parsedYaml: unknown;
  try {
    parsedYaml = parseYaml(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new MergeclauseError(message, 3, "usage");
  }
  const parsed = PlaybookSchema.safeParse(parsedYaml);
  if (!parsed.success) {
    throw new MergeclauseError(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "), 3, "usage");
  }
  return parsed.data;
}

export async function loadPlaybook(path: string): Promise<Playbook> {
  const raw = await readFile(path, "utf8");
  return parsePlaybook(raw);
}

export async function lintFile(docPath: string, rulesPath: string): Promise<LintViolation[]> {
  const [doc, playbook] = await Promise.all([parseFile(docPath), loadPlaybook(rulesPath)]);
  return lintDocument(doc, playbook);
}

export function lintDocument(doc: DocumentAst, playbook: Playbook): LintViolation[] {
  const violations: LintViolation[] = [];
  for (const rule of playbook.locked_clauses) {
    const hits = doc.clauses.filter((clause) => clause.text.toLowerCase().includes(rule.match.toLowerCase()));
    if (hits.length === 0) {
      violations.push({
        ruleId: rule.id,
        path: "document",
        message: `locked clause not present: ${rule.match}`,
      });
      continue;
    }
    if (!hits.some((clause) => clause.text.includes(rule.must_contain))) {
      violations.push({
        ruleId: rule.id,
        path: hits[0]!.path,
        message: `must contain "${rule.must_contain}"`,
      });
    }
  }
  for (const rule of playbook.numeric_caps) {
    for (const clause of doc.clauses) {
      if (!clause.text.toLowerCase().includes(rule.match.toLowerCase())) continue;
      const values = rule.unit ? valuesNearUnit(clause.text, rule.unit) : numericValues(clause.body).map(Number);
      const offenders = values.filter((value) => value > rule.max);
      if (offenders.length === 0) continue;
      const worst = Math.max(...offenders);
      const unit = rule.unit ? ` ${rule.unit}` : "";
      violations.push({
        ruleId: rule.id,
        path: clause.path,
        message: `${worst}${unit} exceeds cap ${rule.max}`,
      });
    }
  }
  if (playbook.undefined_capitalized_terms) violations.push(...undefinedTerms(doc, new Set(playbook.term_allowlist)));
  if (playbook.dangling_cross_references) violations.push(...danglingRefs(doc));
  violations.sort((a, b) => a.ruleId.localeCompare(b.ruleId) || a.path.localeCompare(b.path) || a.message.localeCompare(b.message));
  return violations;
}

function valuesNearUnit(text: string, unit: string): number[] {
  const pattern = new RegExp(String.raw`\b${escapeRegExp(unit)}\b`, "gi");
  const values: number[] = [];
  for (const match of text.matchAll(pattern)) {
    const start = Math.max(0, (match.index ?? 0) - 48);
    const window = text.slice(start, match.index ?? 0);
    for (const value of numericValues(window)) values.push(Number(value));
  }
  return values;
}

function undefinedTerms(doc: DocumentAst, allow: Set<string>): LintViolation[] {
  const defined = new Set(doc.clauses.flatMap((clause) => clause.definitions.map((definition) => definition.term)));
  const violations: LintViolation[] = [];
  const seen = new Set<string>();
  for (const clause of doc.clauses) {
    for (const use of extractCapitalizedUses(clause.body)) {
      if (!use.multi && use.sentenceInitial) continue;
      const term = normalizeTerm(use.term);
      if (!term) continue;
      if (defined.has(term) || allow.has(term) || STOP_TERMS.has(term)) continue;
      const key = `${term}|${clause.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      violations.push({
        ruleId: `undefined-term:${term}`,
        path: clause.path,
        message: `undefined capitalized term "${term}"`,
      });
    }
  }
  return violations;
}

function normalizeTerm(term: string): string | undefined {
  const words = term.split(/\s+/).filter((word) => word.length > 0);
  while (words.length > 0 && words[0] && STOP_TERMS.has(words[0])) words.shift();
  while (words.length > 0 && words[words.length - 1] && STOP_TERMS.has(words[words.length - 1]!)) words.pop();
  if (words.length === 0) return undefined;
  if (words.every((word) => STOP_TERMS.has(word))) return undefined;
  return words.join(" ");
}

function danglingRefs(doc: DocumentAst): LintViolation[] {
  const labels = new Set(doc.clauses.flatMap((clause) => (clause.numbering ? [clause.numbering.label] : [])));
  const violations: LintViolation[] = [];
  const seen = new Set<string>();
  for (const clause of doc.clauses) {
    for (const ref of clause.crossRefs) {
      if (labels.has(ref.target)) continue;
      const key = `${ref.raw}|${clause.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      violations.push({
        ruleId: `dangling-ref:${ref.target}`,
        path: clause.path,
        message: `dangling cross-reference ${ref.raw}`,
      });
    }
  }
  return violations;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function formatViolations(violations: readonly LintViolation[]): string {
  if (violations.length === 0) return "playbook check passed";
  return violations.map((violation) => `${violation.ruleId}  ${violation.path}  ${violation.message}`).join("\n");
}
