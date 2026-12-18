import type { DocumentItem } from '../types/document';
import { parseVoiceNoteContent } from './voiceNote';
import type { ReaderAnnotation } from '../offline/readerAnnotations';

export type LibraryMatch = {doc: DocumentItem; kind:string; excerpt:string; anchor:string};
export function matchLibrary(docs:DocumentItem[], input:string, tab='全部') {
  const q = input.trim().toLowerCase();
  const result: LibraryMatch[] = [];
  if (!q || tab === '联想记录') return result;
  for (const doc of docs) {
    const voice = doc.document_type === 'voice_note';
    const body = doc.raw_content || doc.content_preview || '';
    const text = voice ? parseVoiceNoteContent(body).transcript : body;
    const fields = [
      ['语音转写',voice ? text : ''], ['图注', (doc.image_assets || []).map(a => [a.caption,a.footnote].filter(Boolean).join(' ')).join('\n')],
      ['正文',body], ['摘要',doc.content_preview], ['标题',doc.title], ['文件名',doc.source_file_name], ['网址',doc.source_url],
    ];
    for (const [kind, value] of fields) {
      if (!kind || !value || (tab !== '全部' && tab !== '资料' && tab !== kind)) continue;
      const at = value.toLowerCase().indexOf(q);
      if (at < 0) continue;
      const start = Math.max(value.lastIndexOf('\n',at)+1, at-42);
      const excerpt = value.slice(start,at+q.length+95).split('\n')[0].trim();
      const anchor = kind === '正文' || kind === '语音转写' || kind === '摘要' ? excerpt : '';
      result.push({doc, kind, excerpt, anchor});
      break;
    }
  }
  return result;
}

export function matchMemories(items: ReaderAnnotation[], titles: Map<string,string>, input:string) {
  const q = input.toLowerCase().trim();
  return items.filter(m => !q || [m.question,m.originalIdea,m.selectedText,m.paragraphPreview,m.note,m.sourceTitle,m.via,
    titles.get(m.docId),titles.get(m.sourceDocId || '')].some(x => x?.toLowerCase().includes(q)));
}
