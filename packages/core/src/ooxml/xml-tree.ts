import { MergeclauseError } from "../errors.js";
import { PACKAGE_LIMITS } from "./limits.js";
import { decodeXml } from "./xml.js";

export interface XmlText {
  type: "text";
  raw: string;
  text: string;
}

export interface XmlComment {
  type: "comment";
  raw: string;
}

export interface XmlElement {
  type: "element";
  name: string;
  /** Source text between the name and the tag closer, including the leading space. */
  attrs: string;
  raw: string;
  innerRaw: string;
  selfClosing: boolean;
  children: XmlNode[];
}

export type XmlNode = XmlText | XmlComment | XmlElement;

export function parseFragment(xml: string): XmlNode[] {
  return parseRange(xml, 0, xml.length, 0).nodes;
}

export function attrValue(attrs: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs);
  const raw = match?.[1];
  return raw === undefined ? undefined : decodeXml(raw);
}

function parseRange(xml: string, start: number, end: number, depth: number): { nodes: XmlNode[]; next: number } {
  if (depth > PACKAGE_LIMITS.maxXmlDepth) {
    throw new MergeclauseError(`XML nesting exceeds ${PACKAGE_LIMITS.maxXmlDepth}`, 3, "invalid");
  }
  const nodes: XmlNode[] = [];
  let index = start;
  while (index < end) {
    if (xml.startsWith("<!--", index) || xml.startsWith("<?", index)) {
      const closer = xml.startsWith("<!--", index) ? "-->" : "?>";
      const closeAt = xml.indexOf(closer, index);
      const stop = closeAt < 0 ? end : Math.min(end, closeAt + closer.length);
      nodes.push({ type: "comment", raw: xml.slice(index, stop) });
      index = stop;
      continue;
    }
    if (xml[index] !== "<") {
      const next = xml.indexOf("<", index);
      const stop = next < 0 || next > end ? end : next;
      const raw = xml.slice(index, stop);
      nodes.push({ type: "text", raw, text: decodeXml(raw) });
      index = stop;
      continue;
    }
    if (xml.startsWith("</", index)) return { nodes, next: index };
    const tagClose = tagEnd(xml, index, end);
    if (tagClose < 0) {
      const raw = xml.slice(index, end);
      nodes.push({ type: "text", raw, text: raw });
      return { nodes, next: end };
    }
    const open = xml.slice(index, tagClose + 1);
    const name = /^<([A-Za-z0-9:_-]+)/.exec(open)?.[1] ?? "";
    const selfClosing = /\/\s*>$/.test(open);
    const attrs = open.slice(name.length + 1, selfClosing ? open.length - 2 : open.length - 1);
    if (selfClosing) {
      nodes.push({ type: "element", name, attrs, raw: open, innerRaw: "", selfClosing: true, children: [] });
      index = tagClose + 1;
      continue;
    }
    const innerStart = tagClose + 1;
      const inner = parseRange(xml, innerStart, end, depth + 1);
    const closeTag = `</${name}>`;
    if (!xml.startsWith(closeTag, inner.next)) {
      const raw = xml.slice(index, end);
      nodes.push({ type: "text", raw, text: raw });
      return { nodes, next: end };
    }
    const stop = inner.next + closeTag.length;
    nodes.push({
      type: "element",
      name,
      attrs,
      raw: xml.slice(index, stop),
      innerRaw: xml.slice(innerStart, inner.next),
      selfClosing: false,
      children: inner.nodes,
    });
    index = stop;
  }
  return { nodes, next: index };
}

function tagEnd(xml: string, start: number, end: number): number {
  let quote = "";
  for (let index = start; index < end; index += 1) {
    const char = xml[index] ?? "";
    if (quote) {
      if (char === quote) quote = "";
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }
    if (char === ">") return index;
  }
  return -1;
}
