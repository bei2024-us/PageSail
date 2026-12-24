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

const ASCII_WORD_CHAR_REGEX = /[a-z0-9]/;
const MATH_OPERATOR_REGEX = /[+*^<>≤≥≠≈∑∏∫√∂∞÷×±·%]/;
const MINUS_OPERATOR_REGEX = /(?:^|\s)-(?:\s|\d)|(?:\d)-(?:\d|\s|$)/;
const DIVISION_OPERATOR_REGEX = /\s\/\s|\d\/\d/;
const LATEX_MARKER_REGEX = /[\\$]/;
const GREEK_MATH_REGEX = /[α-ωΑ-ΩΔΣΠ]/;
const FUNCTION_EXPR_REGEX = /\b[a-zA-Z][a-zA-Z0-9_]?\([^)]+\)/;
const NUMERIC_LITERAL_REGEX = /^[\d.,\s%eE+-]+$/;
const CODE_LITERAL_REGEX = /^(?:true|false|null|none|undefined|nan|\[.*\]|\{.*\}|["'].*["'])$/i;
const COMPARISON_OR_ASSIGN_REGEX = /==|!=|<=|>=|:=|=>/;

export function matchesTermPhrase(normalizedHaystack: string, normalizedNeedle: string): boolean {
  if (!normalizedHaystack || !normalizedNeedle) {
    return false;
  }
  const startsWithAsciiWord = ASCII_WORD_CHAR_REGEX.test(normalizedNeedle[0] || '');
  const endsWithAsciiWord = ASCII_WORD_CHAR_REGEX.test(
    normalizedNeedle[normalizedNeedle.length - 1] || '',
  );
  let fromIndex = 0;
  while (fromIndex <= normalizedHaystack.length - normalizedNeedle.length) {
    const idx = normalizedHaystack.indexOf(normalizedNeedle, fromIndex);
    if (idx < 0) {
      return false;
    }
    const endIdx = idx + normalizedNeedle.length;
    const leftBoundaryOk =
      !startsWithAsciiWord || idx === 0 || !ASCII_WORD_CHAR_REGEX.test(normalizedHaystack[idx - 1]);
    const rightBoundaryOk =
      !endsWithAsciiWord ||
      endIdx === normalizedHaystack.length ||
      !ASCII_WORD_CHAR_REGEX.test(normalizedHaystack[endIdx]);
    if (leftBoundaryOk && rightBoundaryOk) {
      return true;
    }
    fromIndex = idx + 1;
  }
  return false;
}

export function isLikelyMathOrAssignmentEquation(
  rawLeft: string,
  rawRight: string,
  rawLine?: string,
): boolean {
  if (rawLine && COMPARISON_OR_ASSIGN_REGEX.test(rawLine)) {
    return true;
  }
  const sides = [rawLeft.trim(), rawRight.trim()];
  for (const side of sides) {
    if (!side) {
      return true;
    }
    if (
      MATH_OPERATOR_REGEX.test(side) ||
      MINUS_OPERATOR_REGEX.test(side) ||
      DIVISION_OPERATOR_REGEX.test(side) ||
      LATEX_MARKER_REGEX.test(side) ||
      GREEK_MATH_REGEX.test(side) ||
      FUNCTION_EXPR_REGEX.test(side) ||
      NUMERIC_LITERAL_REGEX.test(side)
    ) {
      return true;
    }
  }
  if (CODE_LITERAL_REGEX.test(sides[1])) {
    return true;
  }
  return false;
}

export function extractTermAliasPair(line: string): { left: string; right: string } | null {
  const trimmed = line.trim();
  if (!trimmed || COMPARISON_OR_ASSIGN_REGEX.test(trimmed)) {
    return null;
  }
  const equalsMatches = trimmed.match(/[=＝]/g);
  if (!equalsMatches || equalsMatches.length !== 1) {
    return null;
  }
  const pair = trimmed.match(/^([^=＝]+?)\s*[=＝]\s*([^=＝]+)$/);
  if (!pair) {
    return null;
  }
  const rawLeft = pair[1].trim();
  const rawRight = pair[2].trim();
  if (rawLeft.length < 2 || rawLeft.length > 32 || rawRight.length < 2 || rawRight.length > 64) {
    return null;
  }
  if (isLikelyMathOrAssignmentEquation(rawLeft, rawRight, trimmed)) {
    return null;
  }
  const left = normalizeLocalRagText(rawLeft);
  const right = normalizeLocalRagText(rawRight);
  if (left.length < 2 || right.length < 2 || left === right) {
    return null;
  }
  return { left, right };
}

export function buildConnections(docs: DocumentItem[], device: string, current: string) {
  const index = new Map<string, Passage[]>();
  const passages: Passage[] = [];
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
      passages.push(passage);
      const pair = extractTermAliasPair(excerpt);
      if (pair) {
        aliases.push(
          { left: pair.left, right: pair.right, via: passage },
          { left: pair.right, right: pair.left, via: passage },
        );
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
    const seenAliasHits = new Set<string>();
    for (const { left, right, via } of aliases) {
      if (!matchesTermPhrase(text, left)) continue;
      for (const passage of passages) {
        if (passage.docId === via.docId || !matchesTermPhrase(passage.normalized, right)) continue;
        const dedupKey = `${left}\0${right}\0${passage.docId}\0${passage.normalized}`;
        if (seenAliasHits.has(dedupKey)) continue;
        seenAliasHits.add(dedupKey);
        ranked.push({ ...passage, via, score: 12, reason: left + ' → ' + right });
      }
    }
    return ranked.sort((a,b) => b.score - a.score);
  };
}
