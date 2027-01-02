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
      '这里能做什么', '隐私与本机空间',
    ]);
    for (const copy of [
      'About PageSail',
      '页航 PageSail 是面向长文阅读、知识沉淀和音频伴读的个人阅读空间。',
      '收进文章、论文、网页与随手记，安心长读，随时记下灵光一现，也能录成伴读播客在路上慢慢听。',
      '已缓存的内容与搜索索引留在当前设备，断网也能阅读和查找；需要释放空间时，随时前往「管理 → 本机存储」。',
    ]) {
      assert.ok(html.includes(copy), copy);
    }
    assert.match(html, /<button [^>]*aria-label="关闭关于页航"/);
    assert.match(html, /<button [^>]*>我知道了<\/button>/);
  }
});
