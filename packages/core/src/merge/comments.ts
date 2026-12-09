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

export function renderCommentsXml(comments: readonly CommentModel[]): string {
  const items = comments
    .map((comment) => {
      const paraId = comment.paraId ?? "00A00000";
      const date = comment.date ? ` w:date="${escapeAttr(wordDate(comment.date))}"` : "";
      const initials = comment.initials ? ` w:initials="${escapeAttr(comment.initials)}"` : "";
      return `<w:comment w:id="${escapeAttr(comment.id)}" w:author="${escapeAttr(comment.author)}"${date}${initials}><w:p w14:paraId="${escapeAttr(paraId)}" w14:textId="${escapeAttr(paraId)}"><w:pPr><w:pStyle w:val="CommentText"/></w:pPr><w:r><w:t xml:space="preserve">${escapeXml(comment.text)}</w:t></w:r></w:p></w:comment>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments xmlns:w="${W_NS}" xmlns:w14="${W14_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w14">${items}</w:comments>`;
}

export function renderCommentsExtendedXml(comments: readonly CommentModel[]): string {
  const items = comments
    .filter((comment) => comment.paraId)
    .map((comment) => `<w15:commentEx w15:paraId="${escapeAttr(comment.paraId ?? "")}" w15:done="0"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w15:commentsEx xmlns:w15="${W15_NS}" xmlns:mc="${MC_NS}" mc:Ignorable="w15">${items}</w15:commentsEx>`;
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
