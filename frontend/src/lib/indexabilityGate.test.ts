import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isImageOrHandwrittenDocument,
  normalizeCardKeywords,
  resolveDocumentIndexability,
  validateHandwrittenCardInput,
} from './indexabilityGate';

test('resolveDocumentIndexability blocks temp_view and read_later regardless of doc type', () => {
  const doc = {
    document_type: 'markdown',
    parse_status: 'ready',
    indexability_level: 'recommended' as const,
  };
  for (const mode of ['temp_view', 'read_later'] as const) {
    const resolved = resolveDocumentIndexability(doc, mode);
    assert.equal(resolved.level, 'blocked');
    assert.equal(resolved.canForceIndex, false);
    assert.equal(resolved.tone, 'red');
  }
});

test('resolveDocumentIndexability blocks degraded web docs without force option', () => {
  const resolved = resolveDocumentIndexability({
    document_type: 'link',
    parse_status: 'degraded',
    quality_status: 'degraded',
  });
  assert.equal(resolved.level, 'blocked');
  assert.equal(resolved.canForceIndex, false);
});

test('resolveDocumentIndexability detects handwritten/image docs as blocked and allows force when ready', () => {
  const imageDoc = {
    document_type: 'image',
    parse_status: 'ready',
    source_file_name: 'lecture_notes.jpg',
  };
  assert.equal(isImageOrHandwrittenDocument(imageDoc), true);
  const blocked = resolveDocumentIndexability(imageDoc);
  assert.equal(blocked.level, 'blocked');
  assert.equal(blocked.canForceIndex, true);
  assert.equal(blocked.isOverridden, false);

  const overridden = resolveDocumentIndexability({
    ...imageDoc,
    indexability_level: 'blocked',
    indexability_override: true,
  });
  assert.equal(overridden.level, 'blocked');
  assert.equal(overridden.canForceIndex, false);
  assert.equal(overridden.isOverridden, true);
});

test('resolveDocumentIndexability classifies caution and recommended docs', () => {
  const ppt = resolveDocumentIndexability({ document_type: 'pptx', parse_status: 'ready' });
  assert.equal(ppt.level, 'caution');
  assert.equal(ppt.tone, 'amber');

  const voice = resolveDocumentIndexability({ document_type: 'voice_note', parse_status: 'ready' });
  assert.equal(voice.level, 'caution');

  const paddlePdf = resolveDocumentIndexability({
    document_type: 'pdf',
    parse_status: 'ready',
    parser_provider: 'paddleocr',
  });
  assert.equal(paddlePdf.level, 'caution');

  const md = resolveDocumentIndexability({ document_type: 'markdown', parse_status: 'ready' });
  assert.equal(md.level, 'recommended');
  assert.equal(md.tone, 'green');
});

test('normalizeCardKeywords splits, deduplicates, and caps at 12', () => {
  const list = normalizeCardKeywords('PEFT, LoRA，微调 / peft\n参数高效、矩阵分解');
  assert.deepEqual(list, ['PEFT', 'LoRA', '微调', '参数高效', '矩阵分解']);

  const many = normalizeCardKeywords(Array.from({ length: 20 }, (_, i) => `kw${i}`));
  assert.equal(many.length, 12);
});

test('validateHandwrittenCardInput enforces title and confirmation before RAG indexing', () => {
  assert.ok(validateHandwrittenCardInput({ title: '  ', confirmed: false, allowRagIndex: false }));
  assert.ok(validateHandwrittenCardInput({ title: '第3章板书', confirmed: false, allowRagIndex: true }));
  assert.equal(
    validateHandwrittenCardInput({ title: '第3章板书', confirmed: true, allowRagIndex: true }),
    null,
  );
  assert.equal(
    validateHandwrittenCardInput({ title: '草稿', confirmed: false, allowRagIndex: false }),
    null,
  );
});

test('normalizeCardKeywords does not split separators inside math spans', () => {
  assert.deepEqual(normalizeCardKeywords('$a/b$, $f(x, y)$, LoRA'), ['$a/b$', '$f(x, y)$', 'LoRA']);
});
