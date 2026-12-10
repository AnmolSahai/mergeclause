import { MergeclauseError } from "../errors.js";

export interface RevisionSlot {
  kind: "frozen" | "new";
  id?: number;
}

export interface RevisionPlan {
  ids: number[];
  monotonic: boolean;
}

/**
 * Assign revision ids so new w:ins/w:del ids do not collide with ids frozen
 * inside untouched paragraphs. Frozen ids stay put (those paragraphs must remain
 * byte-identical). New ids fill the gaps when that keeps the document-order
 * sequence strictly increasing, and otherwise continue after the highest id.
 */
export function planRevisionIds(slots: readonly RevisionSlot[]): RevisionPlan {
  let maxFrozen = 0;
  for (const slot of slots) {
    if (slot.kind === "frozen" && slot.id !== undefined && slot.id > maxFrozen) maxFrozen = slot.id;
  }
  const ids: number[] = [];
  const used = new Set<number>();
  let prev = 0;
  let monotonic = true;

  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index]!;
    if (slot.kind === "frozen") {
      const id = slot.id ?? 0;
      if (used.has(id) || id <= prev) monotonic = false;
      used.add(id);
      ids.push(id);
      prev = id;
      continue;
    }
    let nextFrozen: number | undefined;
    let newRun = 0;
    for (let look = index; look < slots.length; look += 1) {
      const ahead = slots[look]!;
      if (ahead.kind === "frozen") {
        nextFrozen = ahead.id;
        break;
      }
      newRun += 1;
    }
    const room = nextFrozen === undefined ? Number.POSITIVE_INFINITY : nextFrozen - prev - 1;
    let id = room >= newRun ? prev + 1 : Math.max(prev, maxFrozen) + 1;
    if (nextFrozen !== undefined && id >= nextFrozen) monotonic = false;
    while (used.has(id) || id <= 0) {
      id += 1;
      monotonic = false;
    }
    used.add(id);
    ids.push(id);
    prev = id;
  }

  return { ids, monotonic: monotonic && new Set(ids).size === ids.length };
}

const REV_ID = /<w:(?:ins|del|moveFrom|moveTo)\b[^>]*?\bw:id="([^"]+)"/g;

export function stampPlaceholderIds(xml: string, reserved: Set<number>): string {
  let next = 1;
  for (const id of reserved) if (id >= next) next = id + 1;
  return xml.replaceAll('w:id="__REV__"', () => {
    while (reserved.has(next) || next <= 0) next += 1;
    reserved.add(next);
    const id = next;
    next += 1;
    return `w:id="${id}"`;
  });
}

export function stampRevisionIds(paragraphs: readonly { xml: string; frozen: boolean }[]): {
  xmls: string[];
  ids: number[];
  monotonic: boolean;
} {
  const slots: RevisionSlot[] = [];
  const newSlotIndexes = paragraphs.map(() => [] as number[]);
  paragraphs.forEach((paragraph, paragraphIndex) => {
    for (const match of paragraph.xml.matchAll(REV_ID)) {
      const raw = match[1] ?? "";
      if (!paragraph.frozen && raw === "__REV__") {
        newSlotIndexes[paragraphIndex]!.push(slots.length);
        slots.push({ kind: "new" });
        continue;
      }
      const id = Number(raw);
      if (!Number.isInteger(id)) {
        throw new MergeclauseError(`non-numeric revision id "${raw}"`, 3, "invalid");
      }
      slots.push({ kind: "frozen", id });
    }
  });
  const planned = planRevisionIds(slots);
  const xmls = paragraphs.map((paragraph, paragraphIndex) => {
    if (paragraph.frozen) return paragraph.xml;
    let cursor = 0;
    return paragraph.xml.replaceAll('w:id="__REV__"', () => {
      const slotIndex = newSlotIndexes[paragraphIndex]![cursor]!;
      cursor += 1;
      return `w:id="${planned.ids[slotIndex]}"`;
    });
  });
  return { xmls, ids: planned.ids, monotonic: planned.monotonic };
}

export function collectRevisionIds(xml: string): number[] {
  return [...xml.matchAll(REV_ID)].map((match) => Number(match[1]));
}
