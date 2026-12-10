import { XMLValidator } from "fast-xml-parser";
import { MergeclauseError } from "../errors.js";

const ILLEGAL_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

export function stripIllegalXmlChars(input: string): string {
  return input.replace(ILLEGAL_XML, "");
}

export function escapeXml(input: string): string {
  return stripIllegalXmlChars(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeAttr(input: string): string {
  return escapeXml(input).replace(/"/g, "&quot;");
}

export function decodeXml(input: string): string {
  return input.replace(/&(#[0-9]+|#x[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (entity) => {
    switch (entity) {
      case "&amp;":
        return "&";
      case "&lt;":
        return "<";
      case "&gt;":
        return ">";
      case "&quot;":
        return "\"";
      case "&apos;":
        return "'";
      default: {
        const hex = entity.startsWith("&#x") || entity.startsWith("&#X");
        const digits = hex ? entity.slice(3, -1) : entity.slice(2, -1);
        return xmlCodePoint(Number.parseInt(digits, hex ? 16 : 10));
      }
    }
  });
}

/** XML 1.0 Char, excluding surrogates. Out-of-range references are invalid input, not a crash. */
function xmlCodePoint(value: number): string {
  const illegal =
    !Number.isInteger(value) ||
    value < 0 ||
    value > 0x10ffff ||
    (value >= 0xd800 && value <= 0xdfff) ||
    value <= 0x8 ||
    value === 0xb ||
    value === 0xc ||
    (value >= 0xe && value <= 0x1f);
  if (illegal) throw new MergeclauseError("invalid XML character reference", 3, "invalid");
  return String.fromCodePoint(value);
}

export function assertWellFormed(xml: string, label: string): void {
  const result = XMLValidator.validate(xml);
  if (result === true) return;
  const message = result.err?.msg ?? "invalid XML";
  const line = result.err?.line ?? "?";
  throw new MergeclauseError(`${label} is not well-formed XML (${message} at line ${line})`, 3, "invalid");
}

export function wordDate(iso: string): string {
  const parsed = Date.parse(iso);
  const date = Number.isNaN(parsed) ? new Date() : new Date(parsed);
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export const CONTENT_TYPES = {
  comments: "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
  commentsExtended: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml",
  commentsIds: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsIds+xml",
  commentsExtensible: "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtensible+xml",
  people: "application/vnd.openxmlformats-officedocument.wordprocessingml.people+xml",
  numbering: "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
} as const;

export const REL_TYPES = {
  comments: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
  commentsExtended: "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
  commentsIds: "http://schemas.microsoft.com/office/2016/09/relationships/commentsIds",
  commentsExtensible: "http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible",
  people: "http://schemas.microsoft.com/office/2011/relationships/people",
  numbering: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering",
  styles: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
} as const;

export function ensureContentOverride(xml: string, partName: string, contentType: string): string {
  if (xml.includes(`PartName="${partName}"`)) return xml;
  const override = `<Override PartName="${partName}" ContentType="${contentType}"/>`;
  if (!xml.includes("</Types>")) {
    throw new MergeclauseError("[Content_Types].xml has no Types root", 3, "invalid");
  }
  return xml.replace("</Types>", `${override}</Types>`);
}

export function ensureRelationship(xml: string, type: string, target: string): string {
  if (xml.includes(`Type="${type}"`)) return xml;
  const ids = [...xml.matchAll(/Id="rId(\d+)"/g)].map((match) => Number(match[1]));
  let next = Math.max(0, ...ids) + 1;
  while (xml.includes(`Id="rId${next}"`)) next += 1;
  const rel = `<Relationship Id="rId${next}" Type="${type}" Target="${target}"/>`;
  if (!xml.includes("</Relationships>")) {
    throw new MergeclauseError("document relationships have no Relationships root", 3, "invalid");
  }
  return xml.replace("</Relationships>", `${rel}</Relationships>`);
}
