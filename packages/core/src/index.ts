export { PRODUCT_SLUG, PRODUCT_TITLE, PRODUCT_VERSION, STORE_DIR } from "./product.js";
export { MergeclauseError, type MergeclauseErrorCode } from "./errors.js";
export {
  ClauseSchema,
  CommentModelSchema,
  DocumentAstSchema,
  NumberingSchema,
  ResolutionChoiceSchema,
  SemanticTagSchema,
  SEMANTIC_TAGS,
  stripRawXml,
  type Clause,
  type CommentModel,
  type CrossRef,
  type Definition,
  type DocumentAst,
  type Numbering,
  type NumberToken,
  type PersonModel,
  type ResolutionChoice,
  type SemanticTag,
} from "./ast/schema.js";
export { assignNumbering, classifyParen, formatLabel, parseNumberPrefix } from "./ast/numbering.js";
export { canonicalCompareText, cleanExtractedText, expandLigatures, negationTokens, numericValues } from "./ast/text.js";
export { extractCapitalizedUses, extractCrossRefs, extractDefinitions } from "./ast/terms.js";
export { buildDocx, numPr, type DocxBuildInput, type DocxCommentInput, type DocxParagraphInput } from "./ooxml/build-docx.js";
export { DocxFile } from "./ooxml/docx-file.js";
export { PACKAGE_LIMITS } from "./ooxml/limits.js";
export { extractParagraphPlainText, sliceParagraphs } from "./ooxml/paragraphs.js";
export { planRevisionIds, collectRevisionIds } from "./ooxml/revision-ids.js";
export { parseDocx, parseDocxBuffer, type ParsedDocx } from "./parsers/docx-parser.js";
export { parsePdf, parsePdfBytes, stripRunningMatter, type PdfLine } from "./parsers/pdf-parser.js";
export { parseFile } from "./parsers/parse.js";
export { alignClauses, jaccard, shingles, type Alignment } from "./diff/align.js";
export { semanticDiff, semanticDiffFiles, sortTags, tagRank, type SemanticChange, type SemanticDiff, type SuppressedNoise } from "./diff/semantic.js";
export { formatSemanticDiff } from "./diff/pretty.js";
export { diffText, type TextHunk } from "./diff/token-diff.js";
export {
  formatViolations,
  lintDocument,
  lintFile,
  loadPlaybook,
  parsePlaybook,
  PlaybookSchema,
  type LintViolation,
  type Playbook,
} from "./diff/lint.js";
export {
  clauseConflictLabel,
  conflictsExitCode,
  conflictText,
  formatMergeConflicts,
  mergeDocuments,
  mergeFiles,
  type MergeConflict,
  type MergeInput,
  type MergeResult,
} from "./merge/three-way.js";
export { auditCommentPackage, type CommentPackageParts } from "./merge/comments.js";
export { rewriteParagraphText } from "./merge/run-edit.js";
export {
  listRevisionReport,
  listRevisionReportFile,
  plainDocumentText,
  plainTextFromXml,
  reviseFile,
  traceClauses,
  traceFiles,
  transformXml,
  writeRevisedCopy,
  type RevisionRecord,
  type RevisionReport,
  type RevisionType,
  type TraceIssue,
} from "./merge/revisions.js";
export { planSentenceMerge, splitSentences, type AttributedHunk, type SentencePlan } from "./merge/sentence-merge.js";
export { blameFile, commitPaths, formatBlame, formatLog, initRepo, readLog, type BlameEntry, type LogEntry } from "./repo/history.js";
export {
  DEFAULT_LICENSE_KEY_ID,
  LICENSE_PUBLIC_KEY_PLACEHOLDER,
  LICENSE_PUBLIC_KEYS,
  type LicensePublicJwk,
} from "./license-keys.js";
export {
  COMMUNITY_LICENSE_PLAN,
  LICENSE_VERIFY_URL,
  licenseFilePath,
  licenseStatus,
  signingKeyId,
  type LicenseFailureReason,
  type LicenseOnline,
  type LicenseOnlineStatus,
  type LicensePayload,
  type LicenseState,
  type LicenseStatus,
  type LicenseStatusOptions,
} from "./license.js";
