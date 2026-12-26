import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHECKLIST_DATE_STATUS_META,
  MAX_EPHEMERAL_TOTAL_CHARS,
  buildChecklistExcerptInput,
  buildEphemeralPageExcerptInput,
  buildQuickLookupExcerptInput,
  collectSelectedPagesText,
  formatPageCoverageLabel,
  parsePageSelectionSpec,
} from './ephemeralPageHelper';

test('parsePageSelectionSpec 解析单页、连续范围、中文逗号并去重排序', () => {
  assert.deepEqual(parsePageSelectionSpec('3', 10), { ok: true, pageNumbers: [3] });
  assert.deepEqual(parsePageSelectionSpec('2-4', 10), { ok: true, pageNumbers: [2, 3, 4] });
  assert.deepEqual(parsePageSelectionSpec('2–3', 10), { ok: true, pageNumbers: [2, 3] });
  assert.deepEqual(parsePageSelectionSpec('5，1、5', 10), { ok: true, pageNumbers: [1, 5] });
});

test('parsePageSelectionSpec 拒绝空输入、越界、倒序、非法字符和超过 3 页', () => {
  assert.equal(parsePageSelectionSpec('   ', 10).ok, false);
  assert.equal(parsePageSelectionSpec('0', 10).ok, false);
  assert.equal(parsePageSelectionSpec('11', 10).ok, false);
  assert.equal(parsePageSelectionSpec('4-2', 10).ok, false);
  assert.equal(parsePageSelectionSpec('1-4', 10).ok, false);
  assert.equal(parsePageSelectionSpec('1,2,3,4', 10).ok, false);
  assert.equal(parsePageSelectionSpec('abc', 10).ok, false);
  assert.equal(parsePageSelectionSpec('1', 0).ok, false);
});

test('formatPageCoverageLabel 输出单页、连续与非连续中文覆盖标签', () => {
  assert.equal(formatPageCoverageLabel([2]), '第 2 页');
  assert.equal(formatPageCoverageLabel([3, 2]), '第 2–3 页（共 2 页）');
  assert.equal(formatPageCoverageLabel([1, 3], 1420), '第 1、3 页（共 2 页） · 1,420 字');
});

test('collectSelectedPagesText 识别纯扫描页并在预算内按码点安全截断', async () => {
  const mathBoldA = '\u{1D400}';
  const fakeSession = {
    getPageTextInfo: async (pageNumber: number) => {
      if (pageNumber === 1) {
        return { pageNumber: 1, pageIndex: 0, text: 'LoRA reduces trainable parameters.', itemCount: 1, hasTextLayer: true };
      }
      if (pageNumber === 2) {
        return { pageNumber: 2, pageIndex: 1, text: '', itemCount: 0, hasTextLayer: false };
      }
      return { pageNumber: 3, pageIndex: 2, text: 'Attention scales dot products.', itemCount: 1, hasTextLayer: true };
    },
  };

  const mixed = await collectSelectedPagesText(fakeSession, [3, 1, 2]);
  assert.deepEqual(mixed.requestedPages, [1, 2, 3]);
  assert.deepEqual(mixed.scannedPages, [2]);
  assert.deepEqual(mixed.pages.map((p) => p.pageNumber), [1, 3]);
  assert.equal(mixed.truncated, false);
  assert.match(mixed.previewText, /\[第 1 页\]/);
  assert.match(mixed.previewText, /\[第 3 页\]/);

  const scanOnly = await collectSelectedPagesText(fakeSession, [2]);
  assert.equal(scanOnly.pages.length, 0);
  assert.deepEqual(scanOnly.scannedPages, [2]);

  const overBudget = await collectSelectedPagesText(
    {
      getPageTextInfo: async () => ({
        pageNumber: 1,
        pageIndex: 0,
        text: 'a'.repeat(MAX_EPHEMERAL_TOTAL_CHARS - 1) + mathBoldA + 'tail',
        itemCount: 1,
        hasTextLayer: true,
      }),
    },
    [1],
    MAX_EPHEMERAL_TOTAL_CHARS,
  );
  assert.equal(overBudget.truncated, true);
  assert.equal(overBudget.pages[0].truncated, true);
  assert.equal(overBudget.pages[0].text.length, MAX_EPHEMERAL_TOTAL_CHARS - 1);
  assert.ok(!/[\uD800-\uDBFF]$/.test(overBudget.pages[0].text));
});

test('独立摘录构造方法保留 sourceUnarchived 与出处元数据', () => {
  const quick = buildQuickLookupExcerptInput('  参数高效微调  ', '  与 LoRA 相关 ');
  assert.equal(quick.docId, '');
  assert.equal(quick.kind, 'note');
  assert.equal(quick.sourceUnarchived, true);
  assert.equal(quick.selectedText, '参数高效微调');
  assert.equal(quick.note, '与 LoRA 相关');
  assert.equal(quick.sourceProvenance.fileName, '外部划词查库');
  assert.equal(quick.sourceProvenance.pageIndex, null);

  const pageExcerpt = buildEphemeralPageExcerptInput({
    text: 'LoRA 核心公式',
    fileName: 'lora.pdf',
    contentHash: 'sha256:abc',
    pageNumber: 3,
    coverageLabel: '第 2–3 页（共 2 页）',
  });
  assert.equal(pageExcerpt.kind, 'qa_excerpt');
  assert.equal(pageExcerpt.paragraphIndex, 2);
  assert.equal(pageExcerpt.sourceUnarchived, true);
  assert.equal(pageExcerpt.note, 'LoRA 核心公式');
  assert.deepEqual(pageExcerpt.sourceProvenance, {
    fileName: 'lora.pdf',
    pageIndex: 2,
    section: '第 2–3 页（共 2 页）',
    contentHash: 'sha256:abc',
  });
});

test('buildChecklistExcerptInput 清晰记录歧义日期与未写明字段且 note 非空', () => {
  assert.equal(CHECKLIST_DATE_STATUS_META.ambiguous.label, '日期有歧义 · 请核对');
  const excerpt = buildChecklistExcerptInput(
    {
      task: '提交实验报告',
      due_date: '下周五课前',
      due_date_status: 'ambiguous',
      due_date_note: '原文仅写相对日期，未写明具体月日',
      format_requirement: null,
      submission_method: null,
      source_page: 2,
      quote: '请于下周五课前提交实验报告。',
    },
    { fileName: 'notice.pdf', contentHash: 'sha256:123', coverageLabel: '第 1–2 页（共 2 页）' },
  );
  assert.equal(excerpt.sourceUnarchived, true);
  assert.equal(excerpt.paragraphIndex, 1);
  assert.match(excerpt.note, /日期有歧义/);
  assert.match(excerpt.note, /格式要求：原文未写明/);
  assert.match(excerpt.note, /提交方式：原文未写明/);
  assert.match(excerpt.note, /原文核对：请于下周五课前提交实验报告。/);
});
