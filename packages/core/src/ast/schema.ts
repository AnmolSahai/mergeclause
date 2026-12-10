import { z } from "zod";

export const SemanticTagSchema = z.enum([
  "SILENT_EDIT",
  "NUMERIC_MUTATION",
  "NEGATION_FLIP",
  "DEFINED_TERM_DRIFT",
  "BROKEN_CROSS_REF",
]);

export type SemanticTag = z.infer<typeof SemanticTagSchema>;

export const SEMANTIC_TAGS: readonly SemanticTag[] = SemanticTagSchema.options;

export const NumberTokenSchema = z.object({
  kind: z.enum(["decimal", "alpha", "roman"]),
  raw: z.string().min(1),
});

export type NumberToken = z.infer<typeof NumberTokenSchema>;

export const NumberingSchema = z.object({
  label: z.string().min(1),
  tokens: z.array(NumberTokenSchema).min(1),
  /** True when part of the label was inherited from an ancestor marker such as a bare "(i)". */
  inherited: z.boolean(),
});

export type Numbering = z.infer<typeof NumberingSchema>;

export const CrossRefKindSchema = z.enum(["Section", "Clause", "Article", "Schedule", "Exhibit", "§"]);

export type CrossRefKind = z.infer<typeof CrossRefKindSchema>;

export const CrossRefSchema = z.object({
  kind: CrossRefKindSchema,
  target: z.string().min(1),
  raw: z.string().min(1),
});

export type CrossRef = z.infer<typeof CrossRefSchema>;

export const DefinitionSchema = z.object({
  term: z.string().min(1),
  definition: z.string(),
});

export type Definition = z.infer<typeof DefinitionSchema>;

export const ClauseSchema = z.object({
  id: z.string().min(1),
  paraId: z.string().optional(),
  path: z.string().min(1),
  index: z.number().int().nonnegative(),
  numbering: NumberingSchema.optional(),
  /** Exact numbering prefix as written, including its trailing whitespace. */
  prefixRaw: z.string(),
  /** Accepted text: insertions kept, deletions dropped. */
  text: z.string(),
  /** Numbering prefix removed and whitespace collapsed. Comparison key. */
  body: z.string(),
  hasTrackedChanges: z.boolean(),
  crossRefs: z.array(CrossRefSchema),
  definitions: z.array(DefinitionSchema),
  source: z.enum(["docx", "pdf"]),
  /** body, table, content control, or custom XML. Omitted for PDF. */
  slot: z.enum(["body", "table", "sdt", "customXml"]).optional(),
  /** Exact outer XML of the source paragraph. Present for docx, omitted for pdf and stored snapshots. */
  rawXml: z.string().optional(),
});

export type Clause = z.infer<typeof ClauseSchema>;

export const CommentModelSchema = z.object({
  id: z.string().min(1),
  author: z.string(),
  date: z.string().optional(),
  initials: z.string().optional(),
  text: z.string(),
  /**
   * paraId of the comment's last paragraph. commentsExtended and commentsIds
   * both point at this id.
   */
  paraId: z.string().optional(),
  /** Comment-body paragraph paraIds in order. The last entry is paraId. */
  paragraphParaIds: z.array(z.string()).optional(),
  /** Text of each comment-body paragraph, parallel to paragraphParaIds. */
  paragraphTexts: z.array(z.string()).optional(),
  /** paraId of the document paragraph that anchors the comment. */
  anchorParaId: z.string().optional(),
});

export type CommentModel = z.infer<typeof CommentModelSchema>;

export const PersonModelSchema = z.object({
  author: z.string().min(1),
  providerId: z.string().optional(),
  userId: z.string().optional(),
});

export type PersonModel = z.infer<typeof PersonModelSchema>;

export const DocumentAstSchema = z.object({
  source: z.enum(["docx", "pdf"]),
  clauses: z.array(ClauseSchema),
  comments: z.array(CommentModelSchema),
  people: z.array(PersonModelSchema),
});

export type DocumentAst = z.infer<typeof DocumentAstSchema>;

export const ResolutionChoiceSchema = z.enum(["left", "right", "base"]);

export type ResolutionChoice = z.infer<typeof ResolutionChoiceSchema>;

export function stripRawXml(ast: DocumentAst): DocumentAst {
  return {
    source: ast.source,
    comments: ast.comments,
    people: ast.people,
    clauses: ast.clauses.map((clause) => {
      const copy: Clause = { ...clause };
      delete copy.rawXml;
      return copy;
    }),
  };
}
