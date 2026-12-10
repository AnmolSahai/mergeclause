import type { DocxFile } from "../ooxml/docx-file.js";
import { extractParagraphPlainText, sliceParagraphs, spliceParagraphs } from "../ooxml/paragraphs.js";
import { collectRevisionIds, stampPlaceholderIds } from "../ooxml/revision-ids.js";
import { planSentenceMerge } from "./sentence-merge.js";
import { applyParagraphHunks, rewriteParagraphText } from "./run-edit.js";

const STORY = /^word\/(?:header\d+|footer\d+|footnotes|endnotes)\.xml$/;

export async function mergeStoryParts(options: {
  base: DocxFile;
  left: DocxFile;
  right: DocxFile;
  leftAuthor: string;
  rightAuthor: string;
  date: string;
}): Promise<string[]> {
  const warnings: string[] = [];
  const reserved = new Set(collectRevisionIds((await options.base.text("word/document.xml")) ?? ""));
  const paths = new Set<string>();
  for (const part of await options.base.xmlParts()) {
    if (STORY.test(part.path)) paths.add(part.path);
  }
  for (const path of [...paths].sort()) {
    const baseXml = await options.base.text(path);
    if (!baseXml) continue;
    const leftXml = (await options.left.text(path)) ?? baseXml;
    const rightXml = (await options.right.text(path)) ?? baseXml;
    const merged = mergeStoryXml(baseXml, leftXml, rightXml, options.leftAuthor, options.rightAuthor, options.date);
    for (const warning of merged.warnings) warnings.push(`${path}: ${warning}`);
    if (merged.xml !== baseXml) options.base.setText(path, stampPlaceholderIds(merged.xml, reserved));
  }
  for (const file of [options.left, options.right]) {
    for (const part of await file.xmlParts()) {
      if (!STORY.test(part.path)) continue;
      if ((await options.base.text(part.path)) === undefined) {
        warnings.push(`${part.path} exists only on one side and was not added`);
      }
    }
  }
  return warnings;
}

function mergeStoryXml(
  baseXml: string,
  leftXml: string,
  rightXml: string,
  leftAuthor: string,
  rightAuthor: string,
  date: string,
): { xml: string; warnings: string[] } {
  const warnings: string[] = [];
  const base = sliceParagraphs(baseXml);
  const left = byParaId(sliceParagraphs(leftXml));
  const right = byParaId(sliceParagraphs(rightXml));
  if (sliceParagraphs(leftXml).length !== base.length || sliceParagraphs(rightXml).length !== base.length) {
    warnings.push("paragraph count changed; only paragraphs with the same id were merged");
  }
  const replacements = new Map<number, string>();
  for (const paragraph of base) {
    const id = paragraph.paraId;
    if (!id) continue;
    const leftParagraph = left.get(id);
    const rightParagraph = right.get(id);
    if (!leftParagraph || !rightParagraph) {
      warnings.push(`paragraph ${id} could not be aligned and was left unchanged`);
      continue;
    }
    const baseText = extractParagraphPlainText(paragraph.xml).accepted;
    const leftText = extractParagraphPlainText(leftParagraph.xml).accepted;
    const rightText = extractParagraphPlainText(rightParagraph.xml).accepted;
    if (leftText === baseText && rightText === baseText) continue;
    if (leftText !== baseText && rightText !== baseText && leftText !== rightText) {
      const plan = planSentenceMerge(baseText, leftText, rightText, leftAuthor, rightAuthor);
      if (plan.conflict || !plan.hasEdits) {
        warnings.push(`both sides edited paragraph ${id}; kept the base text`);
        continue;
      }
      const applied = applyParagraphHunks(paragraph.xml, plan.hunks, leftAuthor, date);
      warnings.push(...applied.warnings);
      replacements.set(paragraph.index, applied.xml);
      continue;
    }
    const next = leftText !== baseText ? leftText : rightText;
    const author = leftText !== baseText ? leftAuthor : rightAuthor;
    replacements.set(paragraph.index, rewriteParagraphText(paragraph.xml, next, author, date));
  }
  if (replacements.size === 0) return { xml: baseXml, warnings };
  return { xml: spliceParagraphs(baseXml, replacements), warnings };
}

function byParaId<T extends { paraId?: string }>(items: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    if (item.paraId && !map.has(item.paraId)) map.set(item.paraId, item);
  }
  return map;
}
