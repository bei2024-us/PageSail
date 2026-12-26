import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AboutDialog } from './AboutDialog';

test('the native About dialog preserves its accessible name, content and dismissal buttons', () => {
  for (const isDarkMode of [false, true]) {
    const html = renderToStaticMarkup(<AboutDialog open isDarkMode={isDarkMode} onClose={() => {}} />);
    assert.match(html, /^<dialog [^>]*aria-label="关于页航"[^>]*>.*<\/dialog>$/s);
    assert.match(html, /<h2[^>]*>关于页航<\/h2>/);
    assert.deepEqual([...html.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map(match => match[1]), [
      '核心能力', '使用流程', '隐私说明',
    ]);
    for (const copy of [
      'About PageSail',
      '页航 PageSail 是面向长文阅读、知识沉淀和音频伴读的个人阅读空间。',
      '多源导入、Reader 阅读联想、AI 问答、单篇播客、思想织锦、知识图谱，以及本地缓存和向量治理。',
      '导入内容 → 阅读与联想 → 提问或生成播客 → 复盘归档 → 资源治理。',
      '本机缓存和本地向量用于离线阅读与加速；云端文章可在资源管理中按需清理。',
    ]) {
      assert.ok(html.includes(copy), copy);
    }
    assert.match(html, /<button [^>]*aria-label="关闭关于页航"/);
    assert.match(html, /<button [^>]*>我知道了<\/button>/);
  }
});
