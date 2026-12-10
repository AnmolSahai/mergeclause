/**
 * Caps shared by the CLI, the MCP server, and the Cloudflare Worker.
 * A 1,000-page contract still fits. A 5,000-page upload, a 10 MB run, and a zip bomb do not.
 */
export const PACKAGE_LIMITS = {
  maxPackageBytes: 25 * 1024 * 1024,
  maxZipEntries: 1024,
  maxUncompressedBytes: 64 * 1024 * 1024,
  maxEntryBytes: 16 * 1024 * 1024,
  /** Applied when the uncompressed entry is larger than 1 MiB. */
  maxCompressionRatio: 100,
  maxXmlDepth: 128,
  maxParagraphs: 30_000,
  maxTextNodeChars: 1_000_000,
  maxDocumentXmlChars: 12_000_000,
  maxPageBreaks: 2_500,
  maxPdfPages: 2_000,
  /** One UTF-16 code unit per token. Past this, string diff would split surrogate pairs. */
  maxUniqueTokens: 60_000,
} as const;

export function estimatedPageBreaks(xml: string): number {
  const rendered = xml.match(/<w:lastRenderedPageBreak\b/g)?.length ?? 0;
  const double = xml.match(/<w:br\b[^>]*\bw:type="page"/g)?.length ?? 0;
  const single = xml.match(/<w:br\b[^>]*\bw:type='page'/g)?.length ?? 0;
  return Math.max(rendered, double + single);
}

export function longestTextNode(xml: string): number {
  let longest = 0;
  const open = /<w:(?:t|delText)\b[^>]*>/g;
  let match: RegExpExecArray | null;
  while ((match = open.exec(xml))) {
    const start = match.index + match[0].length;
    const end = xml.indexOf("</w:", start);
    if (end < 0) break;
    const length = end - start;
    if (length > longest) longest = length;
    open.lastIndex = end;
  }
  return longest;
}
