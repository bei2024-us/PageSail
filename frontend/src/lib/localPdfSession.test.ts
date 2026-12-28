import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildLocalPdfDocumentOptions,
  buildSelectionContext,
  clampPdfPage,
  clampPdfScale,
  createLocalPdfSession,
  extractPageTextInfo,
  openLocalPdfDocument,
  pdfCanvasOutputScale,
  searchPageText,
  type LocalPdfDocumentLike,
} from './localPdfSession';

function buildMinimalTwoPagePdf(): Uint8Array {
  const page1Stream = 'BT /F1 18 Tf 72 720 Td (PEFT Parameter-Efficient Fine-Tuning) Tj ET';
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(page1Stream, 'ascii')} >>\nstream\n${page1Stream}\nendstream\nendobj\n`,
    '6 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, 'ascii'));
}

test('buildLocalPdfDocumentOptions 仅使用本地静态资源路径，不含外链 CDN', () => {
  const options = buildLocalPdfDocumentOptions({ data: new Uint8Array([1, 2, 3]) }, '/');
  assert.equal(options.cMapUrl, '/pdfjs/cmaps/');
  assert.equal(options.cMapPacked, true);
  assert.equal(options.standardFontDataUrl, '/pdfjs/standard_fonts/');
  assert.equal(options.useSystemFonts, true);
  assert.doesNotMatch(options.cMapUrl, /https?:\/\//i);
  assert.doesNotMatch(options.standardFontDataUrl, /https?:\/\//i);
});

test('PDF Worker 转移独立副本，不影响原始 ArrayBuffer 或 Uint8Array 子视图', () => {
  const bytes = new Uint8Array([0, 1, 2, 3, 4]);
  for (const data of [bytes.buffer, bytes.subarray(1, 4)]) {
    const options = buildLocalPdfDocumentOptions({ data });
    assert.ok('data' in options);
    const copy = options.data instanceof ArrayBuffer ? new Uint8Array(options.data) : options.data;
    assert.notEqual(copy.buffer, bytes.buffer);
    assert.equal(copy.buffer.byteLength, data.byteLength);
    assert.deepEqual(copy, new Uint8Array(data));
    copy[0] = 99;
    structuredClone(copy, { transfer: [copy.buffer] });
    assert.equal(copy.byteLength, 0);
    assert.deepEqual(bytes, new Uint8Array([0, 1, 2, 3, 4]));
  }
});

test('同一份本地 PDF 数据可连续打开两次', async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const source = { data: buildMinimalTwoPagePdf() };
  const original = source.data.slice();
  for (let i = 0; i < 2; i++) {
    const task = pdfjs.getDocument(buildLocalPdfDocumentOptions(source));
    try {
      assert.equal((await task.promise).numPages, 2);
      assert.deepEqual(source.data, original);
    } finally {
      await task.destroy();
    }
  }
});

test('页码与缩放边界钳制正确', () => {
  assert.equal(clampPdfPage(0, 5), 1);
  assert.equal(clampPdfPage(99, 5), 5);
  assert.equal(clampPdfPage(3.9, 5), 3);
  assert.equal(clampPdfScale(0.1), 0.5);
  assert.equal(clampPdfScale(8), 3.0);
  assert.equal(clampPdfScale(1.236), 1.24);
});

test('没有 doc.destroy 时 session.destroy 仍调用 onDestroy 且重复销毁只执行一次', async () => {
  let destroyCalls = 0;
  const session = createLocalPdfSession(
    {
      numPages: 1,
      getPage: async () => ({ getTextContent: async () => ({ items: [] }) }),
    },
    { onDestroy: () => { destroyCalls += 1; } },
  );

  await session.destroy();
  await session.destroy();
  assert.equal(destroyCalls, 1);
});

test('多页混合 PDF 会话支持中英文提取、扫描页诚实标记、旋转保页与选区上下文', async () => {
  let destroyed = false;
  const pages = [
    {
      items: [
        { str: '1. Introduction', hasEOL: true },
        { str: 'Parameter-Efficient Fine-Tuning (PEFT)', hasEOL: false },
        { str: '参数高效微调旨在降低显存占用。', hasEOL: true },
      ],
    },
    {
      // 模拟纯扫描页：无文本项
      items: [],
    },
    {
      // 模拟仅有空白字符的页
      items: [{ str: '   ', hasEOL: true }],
    },
    {
      items: [
        { str: '2. Method', hasEOL: true },
        { str: 'Loss formula L = sum(x_i) with PEFT adapters.', hasEOL: true },
      ],
    },
  ];
  const mockDoc: LocalPdfDocumentLike = {
    numPages: pages.length,
    getPage: async (pageNumber: number) => ({
      getTextContent: async () => ({ items: pages[pageNumber - 1].items }),
    }),
    destroy: async () => {
      destroyed = true;
    },
  };

  const session = createLocalPdfSession(mockDoc, {
    fileName: 'teacher-peft.pdf',
    initialPage: 1,
    initialScale: 1.0,
    sessionId: 'sess-1',
  });

  // 翻页与越界钳制
  assert.equal(session.prevPage(), 1);
  assert.equal(session.goToPage(4), 4);
  assert.equal(session.nextPage(), 4);
  assert.equal(session.goToPage(2), 2);

  // 缩放/旋转重绘不重置当前页
  assert.equal(session.setScale(1.75), 1.75);
  assert.equal(session.getSnapshot().currentPage, 2);

  // 扫描页严格标记 hasTextLayer: false，不伪造正文
  const scanPage2 = await session.getPageTextInfo(2);
  assert.equal(scanPage2.hasTextLayer, false);
  assert.equal(scanPage2.text, '');
  assert.equal(scanPage2.pageIndex, 1);

  const scanPage3 = await session.getPageTextInfo(3);
  assert.equal(scanPage3.hasTextLayer, false);
  assert.equal(scanPage3.text, '');

  // 中英文与跨页检索跳过纯扫描页
  const matches = await session.searchDocument('PEFT');
  assert.deepEqual(
    matches.map((m) => m.pageNumber),
    [1, 4],
  );
  assert.match(matches[0].snippet, /参数高效微调/);

  // 选区上下文携带 0-based pageIndex 与文件名
  const selection = await session.extractSelectionContext('参数高效微调', 1);
  assert.ok(selection);
  assert.equal(selection.pageNumber, 1);
  assert.equal(selection.pageIndex, 0);
  assert.equal(selection.fileName, 'teacher-peft.pdf');
  assert.equal(selection.hasTextLayer, true);
  assert.match(selection.surroundingContext, /Parameter-Efficient Fine-Tuning/);

  await session.destroy();
  assert.equal(destroyed, true);
  assert.equal(session.getSnapshot().destroyed, true);
});

test('extractPageTextInfo 与 buildSelectionContext / searchPageText 边界处理', async () => {
  const emptyInfo = await extractPageTextInfo(
    { getTextContent: async () => ({ items: [] }) },
    5,
  );
  assert.equal(emptyInfo.pageNumber, 5);
  assert.equal(emptyInfo.pageIndex, 4);
  assert.equal(emptyInfo.hasTextLayer, false);
  assert.equal(searchPageText(emptyInfo, 'any'), null);
  assert.equal(buildSelectionContext('   ', emptyInfo), null);
});

test('真实 pdfjs-dist 离线解析双页最小 PDF：第 1 页有文字层，第 2 页为空白扫描页', async () => {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const bytes = buildMinimalTwoPagePdf();
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    disableFontFace: true,
    useSystemFonts: false,
  });
  const pdfDoc = await loadingTask.promise;
  try {
    const session = createLocalPdfSession(pdfDoc, { fileName: 'minimal-smoke.pdf' });
    assert.equal(session.getSnapshot().pageCount, 2);

    const page1 = await session.getPageTextInfo(1);
    assert.equal(page1.hasTextLayer, true);
    assert.match(page1.text, /PEFT/);

    const page2 = await session.getPageTextInfo(2);
    assert.equal(page2.hasTextLayer, false);
    assert.equal(page2.text, '');

    const hits = await session.searchDocument('Parameter-Efficient');
    assert.deepEqual(
      hits.map((h) => h.pageNumber),
      [1],
    );
    await session.destroy();
  } finally {
    await loadingTask.destroy();
  }
});

test('remote PDF timeout destroys a stuck loading task without waiting for teardown', async () => {
  let destroyed = 0;
  await assert.rejects(openLocalPdfDocument({ url: 'https://example.com/book.pdf' }, {
    timeoutMs: 5,
    startLoad: () => ({
      promise: new Promise<never>(() => {}),
      destroy: () => { destroyed++; return new Promise<void>(() => {}); },
    }),
  }), /超时/);
  assert.equal(destroyed, 1);
});

test('buildLocalPdfDocumentOptions includes wasmUrl and ordinary rejection destroys loadingTask once', async () => {
  const opts = buildLocalPdfDocumentOptions({ url: '/sample.pdf' }, '/app');
  assert.equal(opts.wasmUrl, '/app/pdfjs/wasm/');
  let destroyed = 0;
  await assert.rejects(openLocalPdfDocument({ url: '/bad.pdf' }, {
    startLoad: () => ({
      promise: Promise.reject(new Error('corrupt pdf')),
      destroy: () => { destroyed++; return Promise.resolve(); },
    }),
  }), /corrupt pdf/);
  await new Promise((r) => setImmediate(r));
  assert.equal(destroyed, 1);
});

test('PDF canvas caps high-DPI and poster pages at four megapixels', () => {
  assert.equal(pdfCanvasOutputScale(600, 800, 3), 2);
  for (const [width, height] of [[2000, 3000], [8192, 8192]]) {
    const scale = pdfCanvasOutputScale(width, height, 2);
    const pixels = Math.floor(width * scale) * Math.floor(height * scale);
    assert.ok(pixels > 4_180_000 && pixels <= 4_194_304);
  }
});
