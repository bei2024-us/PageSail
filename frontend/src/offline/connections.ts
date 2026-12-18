import type { DocumentItem } from '../types/document';
import { resolveDegradedNotice } from '../lib/degradedDocument';
import { parseVoiceNoteContent } from '../lib/voiceNote';
import { extractLocalRagTerms, normalizeLocalRagText } from './localRagTokenizer';
import type { RecallSource } from './recall';

export type Connection = RecallSource & {
  score: number;
  reason: string;
  via?: RecallSource;
};

type Passage = RecallSource & { normalized: string };
const stop = new Set('可以 还是 如果 为什么 一个 使用 需要 问题 资料 内容 这个 这些 可能 如何 什么 已经 with from this that the and for'.split(' '));
const termsOf = (text: string) => extractLocalRagTerms(text).filter(t => !stop.has(t) && t.length <= 32);

function sharedPhrase(text: string, other: string, terms: string[]) {
  // Prefer readable runs over overlapping bigrams in the explanation.
  let best = '';
  for (const term of terms) {
    const pos = text.indexOf(term);
    let phrase = term;
    while (phrase.length < 18 && pos + phrase.length < text.length) {
      const next = text.slice(pos, pos + phrase.length + 1);
      if (!other.includes(next)) break;
      phrase = next;
    }
    let left = pos;
    while (left > 0 && phrase.length < 18 && other.includes(text[left - 1] + phrase)) {
      phrase = text[--left] + phrase;
    }
    if (phrase.length > best.length) best = phrase;
  }
  return best.trim();
}

export function buildConnections(docs: DocumentItem[], device: string, current: string) {
  const index = new Map<string, Passage[]>();
  const aliases: { left: string; right: string; via: Passage }[] = [];
  let count = 0;
  // Bound the work performed synchronously when opening a large library.
  for (const doc of docs) {
    if (doc.device_uuid !== device || doc.id === current || doc.content_is_preview ||
        !doc.raw_content || resolveDegradedNotice(doc)) continue;
    const body = doc.document_type === 'voice_note' ? parseVoiceNoteContent(doc.raw_content).transcript : doc.raw_content;
    for (const raw of body.slice(0, 24000).split(/\r?\n/)) {
      const excerpt = raw.trim().slice(0, 360);
      if (excerpt.length < 8 || /^(?:#|!\[|https?:\/\/)/i.test(excerpt)) continue;
      const passage = { docId: doc.id, title: doc.title, excerpt, normalized: normalizeLocalRagText(excerpt) };
      const pair = excerpt.match(/^([^=＝]{2,32})\s*[=＝]\s*([^=＝]{2,64})$/);
      if (pair) {
        const left = normalizeLocalRagText(pair[1]);
        const right = normalizeLocalRagText(pair[2]);
        if (left.length >= 2 && right.length >= 2) {
          aliases.push({ left, right, via: passage }, { left: right, right: left, via: passage });
        }
      }
      for (const term of termsOf(excerpt)) {
        const matches = index.get(term) || [];
        matches.push(passage);
        index.set(term, matches);
      }
      if (++count >= 1600) break;
    }
    if (count >= 1600) break;
  }

  return (query: string): Connection[] => {
    const text = normalizeLocalRagText(query.slice(0, 600));
    const candidates = new Map<Passage, string[]>();
    for (const term of termsOf(text)) {
      for (const passage of index.get(term) || []) {
        const matches = candidates.get(passage) || [];
        matches.push(term);
        candidates.set(passage, matches);
      }
    }
    const ranked: Connection[] = [];
    for (const [passage, matches] of candidates) {
      const exact = text.length >= 3 && passage.normalized.includes(text);
      if (!exact && matches.length < 3) continue;
      const rare = matches.sort((a, b) => index.get(a)!.length - index.get(b)!.length);
      const score = rare.reduce((sum, term) => sum + 1 / Math.sqrt(index.get(term)!.length), 0);
      ranked.push({ ...passage, score: score + (exact ? 5 : 0), reason: '共同线索 · ' + sharedPhrase(text, passage.normalized, rare) });
    }
    // Follow a relation the reader actually stored, never a guessed translation.
    for (const { left, right, via } of aliases) {
      if (!text.includes(left)) continue;
      const term = termsOf(right)[0];
      for (const passage of index.get(term) || []) {
        if (passage.docId === via.docId || !passage.normalized.includes(right)) continue;
        ranked.push({ ...passage, via, score: 12, reason: left + ' → ' + right });
      }
    }
    return ranked.sort((a,b) => b.score - a.score);
  };
}
