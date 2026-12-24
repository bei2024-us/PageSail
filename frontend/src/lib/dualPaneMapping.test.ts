import assert from 'node:assert/strict';
import test from 'node:test';
import { hasOriginalPdfSource, resolvePageNumberForParagraph } from './dualPaneMapping';
import type { DocumentItem } from '../types/document';

test('hasOriginalPdfSource checks retention flag and PDF mime/extension', () => {
  const base: DocumentItem = {
    id: 'd1',
    device_uuid: 'dev-1',
    title: 'Paper',
    raw_content: 'body',
    created_at: null,
  };
  assert.equal(hasOriginalPdfSource(base), false);
  assert.equal(hasOriginalPdfSource({ ...base, has_source_original: true, source_mime_type: 'application/pdf' }), true);
  assert.equal(hasOriginalPdfSource({ ...base, has_source_original: true, source_file_name: 'demo.PDF' }), true);
  assert.equal(hasOriginalPdfSource({ ...base, has_source_original: true, source_mime_type: 'image/png', source_file_name: 'note.png' }), false);
});

test('resolvePageNumberForParagraph returns 1-based page only on unambiguous match', () => {
  const meta = [
    { page_index: 0, text_excerpt: 'Introduction to parameter efficient fine-tuning methods for transformers.' },
    { page_index: 3, text_excerpt: 'Ablation experiments compare low-rank adapters under strict memory budgets.' },
    { page_index: 5, text_excerpt: 'Repeated summary sentence appears on multiple pages for testing ambiguity.' },
    { page_index: 7, text_excerpt: 'Repeated summary sentence appears on multiple pages for testing ambiguity.' },
  ];

  assert.equal(
    resolvePageNumberForParagraph('Ablation experiments compare low-rank adapters under strict memory budgets.', meta),
    4,
  );
  assert.equal(
    resolvePageNumberForParagraph('Repeated summary sentence appears on multiple pages for testing ambiguity.', meta),
    null,
  );
  assert.equal(resolvePageNumberForParagraph('too short', meta), null);
  assert.equal(resolvePageNumberForParagraph('Unmatched paragraph text with enough characters.', meta), null);
});
