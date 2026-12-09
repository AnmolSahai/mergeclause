import { createHash } from "node:crypto";
import type { CommentModel, PersonModel } from "../ast/schema.js";
import { escapeAttr, escapeXml, wordDate } from "../ooxml/xml.js";

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const W14_NS = "http://schemas.microsoft.com/office/word/2010/wordml";
const MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const W15_NS = "http://schemas.microsoft.com/office/word/2012/wordml";

export interface CommentDraft {
  author: string;
  text: string;
  anchorParaId?: string;
  date?: string;
  initials?: string;
}

export function mergeCommentModels(input: {
  base: readonly CommentModel[];
  incoming: readonly CommentModel[];
  extras: readonly CommentDraft[];
  people: readonly PersonModel[];
}): { comments: CommentModel[]; people: PersonModel[] } {
  const comments = input.base.map((comment) => ({ ...comment }));
  let nextId = comments.reduce((max, comment) => Math.max(max, Number(comment.id) || 0), 0) + 1;
  const usedPara = new Set(comments.map((comment) => comment.paraId).filter((id): id is string => Boolean(id)));
  let nextPara = 0xa000;
  const seen = new Set(comments.map(commentKey));

  const allocPara = (): string => {
    let hex = nextPara.toString(16).toUpperCase().padStart(8, "0");
    while (usedPara.has(hex)) {
      nextPara += 1;
      hex = nextPara.toString(16).toUpperCase().padStart(8, "0");
    }
    usedPara.add(hex);
    nextPara += 1;
    return hex;
  };

  const add = (draft: CommentDraft): CommentModel | undefined => {
    if (seen.has(commentKey(draft))) return undefined;
    const comment: CommentModel = {
      id: String(nextId),
      author: draft.author,
      text: draft.text,
      paraId: allocPara(),
    };
    nextId += 1;
    if (draft.date) comment.date = draft.date;
    if (draft.initials) comment.initials = draft.initials;
    if (draft.anchorParaId) comment.anchorParaId = draft.anchorParaId;
    comments.push(comment);
    seen.add(commentKey(comment));
    return comment;
  };

  for (const comment of input.incoming) add(comment);
  for (const extra of input.extras) add(extra);

  const people = new Map<string, PersonModel>();
  for (const person of input.people) {
    if (!people.has(person.author)) people.set(person.author, { ...person });
  }
  for (const comment of comments) {
    if (!people.has(comment.author)) {
      people.set(comment.author, { author: comment.author, providerId: "None", userId: comment.author });
    }
  }
  return {
    comments,
    people: [...people.values()].sort((a, b) => a.author.localeCompare(b.author)),
  };
}

function commentKey(comment: { author: string; text: string; anchorParaId?: string }): string {
  return `${comment.author}\n${comment.text}\n${comment.anchorParaId ?? ""}`;
}

/** Word's commentsExtended and commentsIds both name the comment's last paragraph. */
export function commentParagraphIds(comment: CommentModel): string[] {
  if (comment.paragraphParaIds && comment.paragraphParaIds.length > 0) return comment.paragraphParaIds;
  return [comment.paraId ?? "00A00000"];
}

export function commentDurableId(comment: CommentModel): string {
  return createHash("sha256")
    .update(`${comment.id}\0${comment.author}\0${comment.text}`)
    .digest("hex")
    .slice(0, 8)
    .toUpperCase();
}

export function renderCommentsXml(comments: readonly CommentModel[]): string {
  const items = comments
    .map((comment) => {
      const ids = commentParagraphIds(comment);
      const texts = commentBodyTexts(comment, ids);
      const date = comment.date ? ` w:date="${escapeAttr(wordDate(comment.date))}"` : "";
      const initials = comment.initials ? ` w:initials="${escapeAttr(comment.initials)}"` : "";
      const paragraphs = ids
        .map((paraId, index) => commentParagraphXml(paraId, texts[index] ?? "", index === 0))
        .join("");
      return `<w:comment w:id="${escapeAttr(comment.id)}" w:author="${escapeAttr(comment.author)}"${date}${initials}>${paragraphs}</w:comment>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments xmlns:w="${W_NS}" xmlns:w14="${W14_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w14">${items}</w:comments>`;
}

function commentBodyTexts(comment: CommentModel, ids: readonly string[]): string[] {
  if (comment.paragraphTexts && comment.paragraphTexts.length === ids.length) return [...comment.paragraphTexts];
  return ids.map((_, index) => (index === ids.length - 1 ? comment.text : ""));
}

function commentParagraphXml(paraId: string, text: string, annotation: boolean): string {
  const marker = annotation
    ? `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>`
    : "";
  const body = text ? `<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>` : "";
  return `<w:p w14:paraId="${escapeAttr(paraId)}" w14:textId="${escapeAttr(paraId)}"><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>${marker}${body}</w:p>`;
}

export function renderCommentsExtendedXml(comments: readonly CommentModel[]): string {
  const items = comments
    .map((comment) => {
      const ids = commentParagraphIds(comment);
      const last = ids[ids.length - 1] ?? "";
      return `<w15:commentEx w15:paraId="${escapeAttr(last)}" w15:done="0"/>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w15:commentsEx xmlns:w15="${W15_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w15">${items}</w15:commentsEx>`;
}

export function renderCommentsIdsXml(comments: readonly CommentModel[]): string {
  const items = comments
    .map((comment) => {
      const ids = commentParagraphIds(comment);
      const last = ids[ids.length - 1] ?? "";
      return `<w16cid:commentId w16cid:paraId="${escapeAttr(last)}" w16cid:durableId="${escapeAttr(commentDurableId(comment))}"/>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w16cid:commentsIds xmlns:w16cid="http://schemas.microsoft.com/office/word/2016/wordml/cid" xmlns:mc="${MC_NS}" mc:Ignorable="w16cid">${items}</w16cid:commentsIds>`;
}

export function renderCommentsExtensibleXml(comments: readonly CommentModel[]): string {
  const items = comments
    .map((comment) => {
      const date = wordDate(comment.date ?? "2026-01-15T00:00:00Z");
      return `<w16cex:commentExtensible w16cex:durableId="${escapeAttr(commentDurableId(comment))}" w16cex:dateUtc="${escapeAttr(date)}"/>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w16cex:commentsExtensible xmlns:w16cex="http://schemas.microsoft.com/office/word/2018/wordml/cex" xmlns:mc="${MC_NS}" mc:Ignorable="w16cex">${items}</w16cex:commentsExtensible>`;
}

const COMMENT_TEXT_STYLE =
  `<w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="Comment Text"/><w:basedOn w:val="Normal"/><w:semiHidden/><w:unhideWhenUsed/><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>`;
const COMMENT_REFERENCE_STYLE =
  `<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:semiHidden/><w:unhideWhenUsed/><w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:style>`;

/** Word resolves w:rStyle CommentReference and w:pStyle CommentText. Add either style the file does not already define. */
export function ensureCommentStyles(stylesXml: string): string {
  if (!stylesXml.includes("</w:styles>")) return stylesXml;
  let extra = "";
  if (!stylesXml.includes('w:styleId="CommentText"')) extra += COMMENT_TEXT_STYLE;
  if (!stylesXml.includes('w:styleId="CommentReference"')) extra += COMMENT_REFERENCE_STYLE;
  if (!extra) return stylesXml;
  return stylesXml.replace("</w:styles>", `${extra}</w:styles>`);
}

export interface CommentPackageParts {
  documentXml: string;
  commentsXml: string;
  commentsExtendedXml: string;
  commentsIdsXml: string;
  commentsExtensibleXml: string;
  peopleXml: string;
  contentTypesXml: string;
  relsXml: string;
}

/**
 * Structural checks for comment anchors Word writes and LibreOffice lays out:
 * range start then range end inside the same w:p, then a w:r holding commentReference,
 * and the extended/ids parts naming the comment's last paragraph paraId.
 */
export function auditCommentPackage(parts: CommentPackageParts): string[] {
  const issues: string[] = [];
  const commentIds = idsOf(parts.commentsXml, "w:comment");
  walkAnchors(parts.documentXml, commentIds, issues);
  const blocks = [...parts.commentsXml.matchAll(/<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g)];
  if (blocks.length !== commentIds.length) issues.push("comments.xml comment count does not match w:id attributes");
  const extendedParaIds: string[] = [];
  for (const block of blocks) {
    const open = block[1] ?? "";
    const body = block[2] ?? "";
    const id = /w:id="([^"]+)"/.exec(open)?.[1] ?? "";
    const paraIds = [...body.matchAll(/\bw14:paraId="([^"]+)"/g)].map((match) => match[1] ?? "");
    const last = paraIds[paraIds.length - 1];
    if (!last) {
      issues.push(`comment ${id} has no w14:paraId`);
      continue;
    }
    extendedParaIds.push(last);
    const annotationAt = body.indexOf("<w:annotationRef");
    const firstParagraphEnd = body.indexOf("</w:p>");
    if (annotationAt < 0 || (firstParagraphEnd >= 0 && annotationAt > firstParagraphEnd)) {
      issues.push(`comment ${id} annotationRef is not in the first paragraph`);
    }
    if (!parts.commentsExtendedXml.includes(`w15:paraId="${last}"`)) {
      issues.push(`commentsExtended.xml missing w15:paraId ${last} for comment ${id}`);
    }
    if (!parts.commentsIdsXml.includes(`w16cid:paraId="${last}"`)) {
      issues.push(`commentsIds.xml missing w16cid:paraId ${last} for comment ${id}`);
    }
  }
  const durableIds = [...parts.commentsIdsXml.matchAll(/\bw16cid:durableId="([^"]+)"/g)].map((match) => match[1] ?? "");
  const extensibleIds = [...parts.commentsExtensibleXml.matchAll(/\bw16cex:durableId="([^"]+)"/g)].map((match) => match[1] ?? "");
  if (durableIds.length !== commentIds.length) issues.push("commentsIds.xml count does not match comments");
  if (extensibleIds.join("\n") !== durableIds.join("\n")) {
    issues.push("commentsExtensible.xml durableId list does not match commentsIds.xml");
  }
  if (extendedParaIds.length !== commentIds.length) issues.push("commentsExtended.xml is missing a comment paragraph id");
  for (const part of [
    "/word/comments.xml",
    "/word/commentsExtended.xml",
    "/word/commentsIds.xml",
    "/word/commentsExtensible.xml",
    "/word/people.xml",
  ]) {
    if (!parts.contentTypesXml.includes(`PartName="${part}"`)) issues.push(`[Content_Types].xml missing ${part}`);
  }
  for (const target of ["comments.xml", "commentsExtended.xml", "commentsIds.xml", "commentsExtensible.xml", "people.xml"]) {
    if (!parts.relsXml.includes(`Target="${target}"`)) issues.push(`document.xml.rels missing ${target}`);
  }
  const authors = new Set([...parts.commentsXml.matchAll(/\bw:author="([^"]*)"/g)].map((match) => decodeXml(match[1] ?? "")));
  for (const author of authors) {
    if (!parts.peopleXml.includes(`w15:author="${escapeAttr(author)}"`)) issues.push(`people.xml missing ${author}`);
  }
  return issues;
}

function idsOf(xml: string, tag: string): string[] {
  return [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*\\bw:id="([^"]+)"`, "g"))].map((match) => match[1] ?? "");
}

function walkAnchors(documentXml: string, commentIds: readonly string[], issues: string[]): void {
  const tokens = documentXml.match(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>/g) ?? [];
  let inP = 0;
  let inR = 0;
  let runOpenAt = -1;
  const started = new Map<string, number>();
  const ended = new Map<string, number>();
  const referenced = new Set<string>();
  tokens.forEach((token, index) => {
    if (token.startsWith("<!--") || token.startsWith("<![")) return;
    const name = /^<\/?([A-Za-z0-9:]+)/.exec(token)?.[1];
    if (!name) return;
    const closing = token.startsWith("</");
    const selfClosing = /\/>\s*$/.test(token);
    if (name === "w:p" && !closing && !selfClosing) inP += 1;
    if (name === "w:p" && closing) inP = Math.max(0, inP - 1);
    if (name === "w:r" && !closing && !selfClosing) {
      inR += 1;
      runOpenAt = index;
    }
    if (name === "w:r" && closing) inR = Math.max(0, inR - 1);
    const id = /w:id="([^"]+)"/.exec(token)?.[1] ?? "";
    if (name === "w:commentRangeStart" && !closing) {
      if (inP === 0) issues.push(`commentRangeStart ${id} is outside w:p`);
      if (inR > 0) issues.push(`commentRangeStart ${id} is inside w:r`);
      started.set(id, index);
    }
    if (name === "w:commentRangeEnd" && !closing) {
      if (inP === 0) issues.push(`commentRangeEnd ${id} is outside w:p`);
      if (inR > 0) issues.push(`commentRangeEnd ${id} is inside w:r`);
      if (!started.has(id)) issues.push(`commentRangeEnd ${id} has no commentRangeStart`);
      ended.set(id, index);
    }
    if (name === "w:commentReference" && !closing) {
      if (inR === 0) issues.push(`commentReference ${id} is not inside w:r`);
      const endAt = ended.get(id);
      if (endAt === undefined) issues.push(`commentReference ${id} appears before commentRangeEnd`);
      else if (runOpenAt < endAt) issues.push(`commentReference ${id} run starts before commentRangeEnd`);
      referenced.add(id);
    }
  });
  for (const id of commentIds) {
    if (!started.has(id)) issues.push(`comment ${id} has no commentRangeStart`);
    if (!ended.has(id)) issues.push(`comment ${id} has no commentRangeEnd`);
    if (!referenced.has(id)) issues.push(`comment ${id} has no commentReference`);
  }
  for (const id of started.keys()) {
    if (!commentIds.includes(id)) issues.push(`comment anchor ${id} is missing from comments.xml`);
  }
}

function decodeXml(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

export function renderPeopleXml(people: readonly PersonModel[]): string {
  const items = people
    .map((person) => {
      const provider = person.providerId ?? "None";
      const user = person.userId ?? person.author;
      return `<w15:person w15:author="${escapeAttr(person.author)}"><w15:presenceInfo w15:providerId="${escapeAttr(provider)}" w15:userId="${escapeAttr(user)}"/></w15:person>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w15:people xmlns:w15="${W15_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w15">${items}</w15:people>`;
}
