import { resolveDegradedNotice } from '../lib/degradedDocument';
import type { DocumentItem } from '../types/document';
import { parseVoiceNoteContent } from '../lib/voiceNote';
import { extractLocalRagTerms, normalizeLocalRagText } from './localRagTokenizer';

export type RecallSource = { docId: string; title: string; excerpt: string };

export function searchRecall(documents: DocumentItem[], currentId: string, deviceId: string, selection: string, hint: string) {
  const phrases = [selection, hint].map(normalizeLocalRagText).filter(text => text.length >= 2);
  const terms = new Set(phrases.flatMap(extractLocalRagTerms));
  if (!terms.size) return [];
  const results: (RecallSource & { score: number })[] = [];
  for (const doc of documents) {
    if (doc.device_uuid !== deviceId || doc.id === currentId || doc.content_is_preview ||
        !doc.raw_content || resolveDegradedNotice(doc)) continue;
    const body = doc.document_type === 'voice_note'
      ? parseVoiceNoteContent(doc.raw_content).transcript : doc.raw_content;
    for (const line of body.split(/\r?\n/)) {
      const text = line.trim();
      if (!text || /^!\[/.test(text)) continue;
      const normalized = normalizeLocalRagText(text);
      const hits = [...terms].filter(term => normalized.includes(term));
      if (!hits.length) continue;
      const exact = phrases.filter(phrase => normalized.includes(phrase));
      const score = exact.length * 10 + hits.length;
      if (results.length === 5 && results[4].score >= score) continue;
      const pos = text.toLowerCase().indexOf(exact[0] || hits[0]);
      const start = Math.max(0, pos - 80);
      results.push({ docId: doc.id, title: doc.title, excerpt: text.slice(start, start + 360), score });
      results.sort((a, b) => b.score - a.score);
      results.length = Math.min(results.length, 5);
    }
  }
  return results;
}
