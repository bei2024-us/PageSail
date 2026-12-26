import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildQuestionAnswerExcerptInput,
  extractTempPdfPageCorpus,
  listSavedQuestionsForMatching,
  matchQuestionsAgainstTempCorpus,
  splitPageTextIntoSegments,
} from './tempQuestionMatcher';
import {
  __resetReaderAnnotationsForTests,
  addReaderAnnotation,
} from '../offline/readerAnnotations';
import {
  __resetTerminologyStoreForTests,
  upsertConfirmedTerm,
} from '../offline/terminologyStore';

function installMemoryLocalStorage() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: storage },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  });
  return map;
}

test('splitPageTextIntoSegments 按段落和句号拆分长段并保留原文', () => {
  const longText = `${'LoRA freezes base weights. '.repeat(20)}\n\nSecond paragraph.`;
  const segs = splitPageTextIntoSegments(longText);
  assert.ok(segs.length >= 3);
  assert.equal(segs[segs.length - 1], 'Second paragraph.');
  assert.ok(segs.every((s) => s.length <= 320));
});

test('extractTempPdfPageCorpus 限制最大扫描页、跳过扫描页并响应 AbortSignal', async () => {
  const fakeSession = {
    getPageTextInfo: async (pageNumber: number) => {
      if (pageNumber === 2) {
        return { pageNumber: 2, pageIndex: 1, text: '', itemCount: 0, hasTextLayer: false };
      }
      return {
        pageNumber,
        pageIndex: pageNumber - 1,
        text: `Page ${pageNumber} explains LoRA adapters.`,
        itemCount: 1,
        hasTextLayer: true,
      };
    },
  };

  const corpus = await extractTempPdfPageCorpus(fakeSession, 25, { maxPages: 3 });
  assert.equal(corpus.totalPages, 25);
  assert.equal(corpus.truncatedByPageLimit, true);
  assert.deepEqual(corpus.scannedTextPages, [1, 3]);
  assert.deepEqual(corpus.skippedScanOnlyPages, [2]);
  assert.equal(corpus.chunks.length, 2);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    extractTempPdfPageCorpus(fakeSession, 5, { signal: ac.signal }),
    (err: unknown) => err instanceof Error && err.name === 'AbortError',
  );
});

test('listSavedQuestionsForMatching 置顶待补原文问题并按规范文本去重', () => {
  installMemoryLocalStorage();
  __resetReaderAnnotationsForTests();
  try {
    addReaderAnnotation({
      docId: 'doc-1',
      paragraphIndex: 0,
      kind: 'qa_excerpt',
      question: 'LoRA 为什么省显存？',
      note: '已有旧答案',
    });
    addReaderAnnotation({
      sourceUnarchived: true,
      paragraphIndex: 0,
      kind: 'qa_excerpt',
      question: 'lora 为什么省显存？',
      note: '待补原文',
    });
    addReaderAnnotation({
      sourceUnarchived: true,
      paragraphIndex: 0,
      kind: 'qa_excerpt',
      question: 'PEFT 如何避免全量微调？',
      note: '待补原文',
    });

    const list = listSavedQuestionsForMatching(new Set(['doc-1']));
    assert.equal(list.length, 2);
    assert.ok(list.every((item) => item.isUnanswered));
    assert.ok(list.some((item) => item.question.includes('PEFT')));
  } finally {
    __resetReaderAnnotationsForTests();
  }
});

test('matchQuestionsAgainstTempCorpus 支持中英匹配、已确认术语扩展并限制每题条数', async () => {
  installMemoryLocalStorage();
  __resetTerminologyStoreForTests();
  try {
    upsertConfirmedTerm(
      {
        left: 'PEFT',
        right: '参数高效微调',
        domain: 'ml',
      },
      'dev-qa-test',
    );

    const fakeSession = {
      getPageTextInfo: async (pageNumber: number) => ({
        pageNumber,
        pageIndex: pageNumber - 1,
        text:
          pageNumber === 1
            ? 'LoRA 通过冻结基础权重并训练低秩矩阵，属于典型的参数高效微调方法。\n\nLoRA reduces trainable parameters significantly.'
            : 'Cooking pasta requires salted boiling water.',
        itemCount: 1,
        hasTextLayer: true,
      }),
    };
    const corpus = await extractTempPdfPageCorpus(fakeSession, 2);
    const results = matchQuestionsAgainstTempCorpus(
      [
        {
          id: 'q1',
          question: 'PEFT 如何避免全量微调',
          isUnanswered: true,
          createdAt: '2026-12-26T00:00:00Z',
        },
        {
          id: 'q2',
          question: 'LoRA trainable parameters',
          isUnanswered: true,
          createdAt: '2026-12-26T00:00:00Z',
        },
        {
          id: 'q3',
          question: '量子纠缠退相干时间',
          isUnanswered: false,
          createdAt: '2026-12-25T00:00:00Z',
        },
      ],
      corpus,
      { deviceUuid: 'dev-qa-test', maxHitsPerQuestion: 2 },
    );

    assert.equal(results[0].hits.length, 1);
    assert.equal(results[0].hits[0].pageNumber, 1);
    assert.match(results[0].hits[0].matchedViaConfirmedTerm ?? '', /PEFT/);

    assert.ok(results[1].hits.length >= 1);
    assert.equal(results[1].hits[0].pageNumber, 1);

    assert.equal(results[2].hits.length, 0);
  } finally {
    __resetTerminologyStoreForTests();
  }
});

test('buildQuestionAnswerExcerptInput 生成合规独立摘录且 note 非空', () => {
  const input = buildQuestionAnswerExcerptInput({
    question: 'PEFT 如何避免全量微调？',
    evidenceText: '  LoRA 仅训练低秩矩阵 A 和 B。  ',
    fileName: 'lora.pdf',
    contentHash: 'sha256:xyz',
    pageNumber: 2,
  });
  assert.equal(input.docId, '');
  assert.equal(input.kind, 'qa_excerpt');
  assert.equal(input.sourceUnarchived, true);
  assert.equal(input.paragraphIndex, 1);
  assert.equal(input.note, 'LoRA 仅训练低秩矩阵 A 和 B。');
  assert.equal(input.sourceProvenance.section, '新材料答旧问题 · 第 2 页');
});

test('splitPageTextIntoSegments does not drop a long sentence after a non-empty segment', () => {
  const first = '短句。';
  const second = 'x'.repeat(720) + '。';
  const segments = splitPageTextIntoSegments(`${first} ${second}`);
  assert.equal(segments.join('').replace(/\s/g, ''), `${first}${second}`.replace(/\s/g, ''));
});
