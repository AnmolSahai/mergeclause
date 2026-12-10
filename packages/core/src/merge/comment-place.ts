import { commentEnds, extractParagraphPlainText, splitParagraph } from "../ooxml/paragraphs.js";
import { decodeXml, escapeAttr, escapeXml } from "../ooxml/xml.js";
import { parseFragment, type XmlElement, type XmlNode } from "../ooxml/xml-tree.js";

export interface CommentSpan {
  id: string;
  start: number;
  end: number;
}

const TAG_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>|[^<]+/g;

/** Accepted-text offsets of each comment range in a paragraph. Offsets match extractParagraphPlainText. */
export function commentSpans(paragraphXml: string): CommentSpan[] {
  const tokens = paragraphXml.match(TAG_RE) ?? [];
  const stack: string[] = [];
  let offset = 0;
  const open = new Map<string, number>();
  const spans: CommentSpan[] = [];
  for (const token of tokens) {
    if (!token.startsWith("<")) {
      const inText = stack.includes("w:t") || stack.includes("w:delText");
      if (inText && !stack.includes("w:del") && !stack.includes("w:moveFrom")) offset += decodeXml(token).length;
      continue;
    }
    if (token.startsWith("<!--") || token.startsWith("<![")) continue;
    if (token.startsWith("</")) {
      const name = /^<\/([A-Za-z0-9:]+)/.exec(token)?.[1];
      if (!name) continue;
      const index = stack.lastIndexOf(name);
      if (index >= 0) stack.splice(index, 1);
      continue;
    }
    const name = /^<([A-Za-z0-9:]+)/.exec(token)?.[1];
    if (!name) continue;
    const id = /(?:^|\s)w:id="([^"]*)"/.exec(token)?.[1];
    if (name === "w:commentRangeStart" && id !== undefined) open.set(id, offset);
    if (name === "w:commentRangeEnd" && id !== undefined) {
      const start = open.get(id);
      if (start !== undefined && offset >= start) spans.push({ id, start, end: offset });
    }
    const selfClosing = /\/>\s*$/.test(token);
    const movedAway = stack.includes("w:moveFrom");
    if ((name === "w:tab" || name === "w:br" || name === "w:cr") && !stack.includes("w:del") && !movedAway) offset += 1;
    if (!selfClosing) stack.push(name);
  }
  return spans;
}

interface LiveSpan extends CommentSpan {
  started: boolean;
  ended: boolean;
}

/**
 * Insert comment ranges so each span covers the same accepted-text offsets it had
 * in the source paragraph. A span that does not fit the output text wraps the paragraph.
 */
export function placeCommentSpans(paragraphXml: string, spans: readonly CommentSpan[]): string {
  const fresh = spans.filter((span) => span.end >= span.start && !hasRange(paragraphXml, span.id));
  if (fresh.length === 0) return paragraphXml;
  const accepted = extractParagraphPlainText(paragraphXml).accepted.length;
  const fitted = fresh.filter((span) => span.start <= accepted && span.end <= accepted);
  const overflow = fresh.filter((span) => span.end > accepted || span.start > accepted).map((span) => span.id);
  let xml = paragraphXml;
  if (overflow.length > 0) {
    const { open, pPr, inner } = splitParagraph(xml);
    xml = `${open}${pPr}${commentStartsSafe(overflow)}${inner}${commentEnds(overflow)}</w:p>`;
  }
  if (fitted.length === 0) return xml;
  const { open, pPr, inner } = splitParagraph(xml);
  const ctx: PlaceCtx = {
    offset: 0,
    out: "",
    spans: fitted.map((span) => ({ ...span, started: false, ended: false })),
  };
  emitNodes(parseFragment(inner), ctx);
  flush(ctx);
  for (const span of ctx.spans) {
    if (!span.started) {
      ctx.out += rangeStart(span.id);
      span.started = true;
    }
    if (!span.ended) {
      ctx.out += commentEnds([span.id]);
      span.ended = true;
    }
  }
  return `${open}${pPr}${ctx.out}</w:p>`;
}

function commentStartsSafe(ids: readonly string[]): string {
  return ids.map((id) => rangeStart(id)).join("");
}

function hasRange(xml: string, id: string): boolean {
  return new RegExp(`<w:commentRangeStart\\b[^>]*\\bw:id="${escapeAttr(id)}"`).test(xml);
}

function rangeStart(id: string): string {
  return `<w:commentRangeStart w:id="${escapeAttr(id)}"/>`;
}

interface PlaceCtx {
  offset: number;
  out: string;
  spans: LiveSpan[];
}

function flush(ctx: PlaceCtx): void {
  let moved = true;
  while (moved) {
    moved = false;
    for (const span of ctx.spans) {
      if (span.started && !span.ended && span.end === ctx.offset) {
        ctx.out += commentEnds([span.id]);
        span.ended = true;
        moved = true;
      }
    }
    for (const span of ctx.spans) {
      if (!span.started && span.start === ctx.offset) {
        ctx.out += rangeStart(span.id);
        span.started = true;
        moved = true;
        if (!span.ended && span.end === ctx.offset) {
          ctx.out += commentEnds([span.id]);
          span.ended = true;
        }
      }
    }
  }
}

function emitNodes(nodes: readonly XmlNode[], ctx: PlaceCtx): void {
  flush(ctx);
  for (const node of nodes) {
    emitNode(node, ctx);
    flush(ctx);
  }
}

function emitNode(node: XmlNode, ctx: PlaceCtx): void {
  if (node.type !== "element") {
    ctx.out += node.raw;
    return;
  }
  if (node.name === "w:r") {
    emitRun(node, ctx);
    return;
  }
  const visible = extractParagraphPlainText(node.raw).accepted.length;
  const end = ctx.offset + visible;
  if (visible === 0 || !interior(ctx, ctx.offset, end)) {
    flush(ctx);
    ctx.out += node.raw;
    ctx.offset = end;
    flush(ctx);
    return;
  }
  ctx.out += `<${node.name}${node.attrs}>`;
  emitNodes(node.children, ctx);
  ctx.out += `</${node.name}>`;
}

function emitRun(node: XmlElement, ctx: PlaceCtx): void {
  const visible = extractParagraphPlainText(node.raw).accepted.length;
  const end = ctx.offset + visible;
  if (!interior(ctx, ctx.offset, end)) {
    flush(ctx);
    ctx.out += node.raw;
    ctx.offset = end;
    flush(ctx);
    return;
  }
  const rPr = node.children.find((child) => child.type === "element" && child.name === "w:rPr");
  const rPrRaw = rPr?.type === "element" ? rPr.raw : "";
  let open = false;
  const close = (): void => {
    if (!open) return;
    ctx.out += "</w:r>";
    open = false;
  };
  const ensure = (): void => {
    if (open) return;
    ctx.out += `<w:r${node.attrs}>${rPrRaw}`;
    open = true;
  };
  for (const child of node.children) {
    if (child.type === "element" && child.name === "w:rPr") continue;
    if (child.type === "element" && child.name === "w:t") {
      const text = extractParagraphPlainText(child.raw).accepted;
      let local = 0;
      while (local < text.length) {
        const room = step(ctx, text.length - local);
        if (room === 0) {
          close();
          const before = ctx.out.length;
          flush(ctx);
          if (ctx.out.length === before) {
            ensure();
            ctx.out += `<w:t xml:space="preserve">${escapeXml(text.slice(local, local + 1))}</w:t>`;
            local += 1;
            ctx.offset += 1;
          }
          continue;
        }
        ensure();
        ctx.out += `<w:t xml:space="preserve">${escapeXml(text.slice(local, local + room))}</w:t>`;
        local += room;
        ctx.offset += room;
      }
      continue;
    }
    if (child.type === "element" && (child.name === "w:tab" || child.name === "w:br" || child.name === "w:cr")) {
      if (step(ctx, 1) === 0) {
        close();
        flush(ctx);
      }
      ensure();
      ctx.out += child.raw;
      ctx.offset += 1;
      continue;
    }
    ensure();
    ctx.out += child.raw;
  }
  close();
  flush(ctx);
}

function interior(ctx: PlaceCtx, start: number, end: number): boolean {
  return ctx.spans.some(
    (span) => (span.start > start && span.start < end) || (span.end > start && span.end < end),
  );
}

function step(ctx: PlaceCtx, available: number): number {
  if (available <= 0) return 0;
  let nearest = available;
  for (const span of ctx.spans) {
    if (!span.started && span.start === ctx.offset) return 0;
    if (span.started && !span.ended && span.end === ctx.offset) return 0;
    if (!span.started && span.start > ctx.offset) nearest = Math.min(nearest, span.start - ctx.offset);
    if (span.started && !span.ended && span.end > ctx.offset) nearest = Math.min(nearest, span.end - ctx.offset);
  }
  return nearest;
}
