import type { DocumentItem } from '../types/document';

export const searchDocuments = (documents: DocumentItem[], query: string, limit = 8): DocumentItem[] => {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  return documents.filter((document) =>
    [document.title, document.content_preview, document.raw_content, document.source_file_name]
      .some((value) => typeof value === 'string' && value.toLocaleLowerCase().includes(needle)),
  ).slice(0, limit);
};
