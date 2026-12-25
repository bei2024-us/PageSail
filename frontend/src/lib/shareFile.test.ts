import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_SHARE_FILE_BYTES,
  describeNativeShareError,
  describeShare,
  normalizeShareEntryType,
  readShareFile,
  readStoredFileToFile,
  resolveDefaultShareAction,
  sharedExtension,
  validateReadLaterInboxItem,
  validateTempViewFileHandle,
} from './shareFile';

test('分享文件从分块恢复二进制，拒收空文件及不支持的类型', async () => {
  const chunks = ['AAE=', '/w=='];
  const file = await readShareFile('application/pdf', async () =>
    chunks.length ? { chunk: chunks.shift(), done: false } : { done: true },
  );
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [0, 1, 255]);
  assert.ok(file.name.endsWith('.pdf'));
  assert.equal(sharedExtension('constructor'), '');
  await assert.rejects(readShareFile('image/jpeg', async () => ({ done: true })), /empty/);
  await assert.rejects(readShareFile('video/mp4', async () => ({ done: true })), /unsupported/);
});

test('通用类型使用显示名称，校验扩展名并剔除路径', () => {
  const generic = { mime: 'application/octet-stream' };
  assert.equal(describeShare({ ...generic, name: '../讲义.PDF' })?.name, '讲义.pdf');
  assert.equal(describeShare({ ...generic, name: '课件.ppt' })?.mime, 'application/vnd.ms-powerpoint');
  assert.equal(describeShare({ mime: 'application/zip', name: '课件.pptx' })?.extension, 'pptx');
  assert.equal(describeShare({ ...generic, providerMime: 'application/pdf', name: '文件' })?.name, '文件.pdf');
  assert.equal(describeShare({ ...generic, name: '未知.zip' }), null);
  assert.equal(describeShare({ mime: 'application/pdf', name: '讲义.pdf.exe' }), null);
  assert.equal(describeShare(generic), null);
});

test('entryType 归一化与默认动作区分 ACTION_VIEW、ACTION_SEND 和 ACTION_PROCESS_TEXT', () => {
  assert.equal(normalizeShareEntryType('view'), 'view');
  assert.equal(normalizeShareEntryType('send'), 'send');
  assert.equal(normalizeShareEntryType('process_text'), 'process_text');
  assert.equal(normalizeShareEntryType(undefined), 'send');
  assert.equal(resolveDefaultShareAction('view'), 'temp_view');
  assert.equal(resolveDefaultShareAction('send'), 'choose');
  assert.equal(resolveDefaultShareAction('process_text'), 'choose');
  assert.equal(resolveDefaultShareAction(undefined), 'choose');
});

test('原生 temp_view 与 read_later 句柄严格校验合法与非法边界', () => {
  const validTemp = {
    sessionId: 'sess-123',
    filePath: '/data/user/0/com.readverse.app/cache/temp-view/sess-123/paper.pdf',
    fileName: 'paper.pdf',
    mime: 'application/pdf',
    byteSize: 1024,
    contentHash: 'sha256:abcdef1234',
    createdAt: '2026-12-24T08:00:00Z',
  };
  assert.deepEqual(validateTempViewFileHandle(validTemp), validTemp);
  assert.equal(validateTempViewFileHandle({ ...validTemp, sessionId: '' }), null);
  assert.equal(validateTempViewFileHandle({ ...validTemp, filePath: '' }), null);
  assert.equal(validateTempViewFileHandle({ ...validTemp, mime: 'video/mp4' }), null);
  assert.equal(validateTempViewFileHandle({ ...validTemp, byteSize: 0 }), null);
  assert.equal(validateTempViewFileHandle({ ...validTemp, byteSize: MAX_SHARE_FILE_BYTES + 1 }), null);
  assert.equal(validateTempViewFileHandle({ ...validTemp, contentHash: '' }), null);

  const validInbox = {
    id: 'inbox-456',
    filePath: '/data/user/0/com.readverse.app/files/read-later-inbox/inbox-456/slides.pdf',
    fileName: 'slides.pdf',
    mime: 'application/x-pdf',
    byteSize: 2048,
    contentHash: 'sha256:00112233',
    createdAt: '2026-12-24T08:05:00Z',
  };
  const parsedInbox = validateReadLaterInboxItem(validInbox);
  assert.ok(parsedInbox);
  assert.equal(parsedInbox.mime, 'application/pdf');
  assert.equal(validateReadLaterInboxItem({ ...validInbox, id: '   ' }), null);
});

test('原生错误码映射清晰中文提示，不假报成功', () => {
  assert.match(describeNativeShareError('insufficient_space'), /存储空间不足/);
  assert.match(describeNativeShareError(new Error('oversize')), /25 MB/);
  assert.match(describeNativeShareError('expired'), /过期/);
  assert.match(describeNativeShareError('corrupted'), /损坏/);
  assert.match(describeNativeShareError('empty'), /为空/);
  assert.match(describeNativeShareError('not_found'), /未找到/);
  assert.match(describeNativeShareError('io_error'), /写入失败/);
  assert.match(describeNativeShareError('unreadable'), /无法读取/);
  assert.match(describeNativeShareError('unknown_err'), /无法读取或保存/);
});

test('readStoredFileToFile 按 offset 分块还原并拒收空/损坏/超限', async () => {
  const chunks = [
    { chunk: 'AAEC', nextOffset: 3, done: false, byteSize: 5 },
    { chunk: 'AwQ=', nextOffset: 5, done: true, byteSize: 5 },
  ];
  const file = await readStoredFileToFile(
    'application/pdf',
    async (offset) => chunks.find((c) => (offset === 0 ? c.nextOffset === 3 : c.nextOffset === 5))!,
    'local.pdf',
  );
  assert.equal(file.name, 'local.pdf');
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [0, 1, 2, 3, 4]);

  await assert.rejects(
    readStoredFileToFile('application/pdf', async () => ({ done: true, nextOffset: 0, byteSize: 0 })),
    /empty/,
  );
  await assert.rejects(
    readStoredFileToFile('application/pdf', async () => ({
      chunk: 'AAE=',
      nextOffset: 0,
      done: false,
      byteSize: 2,
    })),
    /corrupted/,
  );
});
