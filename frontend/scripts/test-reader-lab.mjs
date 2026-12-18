import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(7000);
const url = 'http://127.0.0.1:5181/';
await page.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort());
const openExercise = async () => {
  await page.goto(url+'?classic=1');
  await page.getByText('翻译练习', { exact: true }).first().click();
  await page.locator('[data-rag-paragraph]').first().waitFor();
};
try {
  await openExercise();
  const paragraph = page.locator('[data-rag-paragraph]').filter({ hasText: '中国传统文化' }).first();
  const selectPhrase = async () => {
  await paragraph.evaluate(el => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const offset = node.textContent.indexOf('传统文化');
      if (offset < 0) continue;
      window.getSelection().setBaseAndExtent(node, offset, node, offset + 4);
      node.parentElement.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      return;
    }
    throw Error('未找到选区');
  });
  await page.getByText('超级联想', { exact: true }).click();
  };
  await selectPhrase();
  await page.getByLabel('联想问题').fill('之前记过的 traditional culture 例句？');
  await page.getByText('查找', { exact: true }).click();
  await page.getByRole('button', { name: /Short films.*留下双向联想/ }).first().click();
  await paragraph.locator('summary').waitFor();
  await openExercise();
  await paragraph.locator('summary').click();
  assert.match(await paragraph.innerText(), /Short films bring/);
  await page.screenshot({ path: 'artifacts/recall-card.png', animations: 'disabled' });
  await page.getByText(/回到原文 · 英语写作摘录/).click();
  await page.locator('[data-rag-paragraph].wormhole-jump-hit').filter({ hasText: 'Short films bring' }).waitFor();
  await openExercise();
  await paragraph.getByLabel('删除批注').click();
  await openExercise();
  assert.equal(await paragraph.locator('summary').count(), 0);
  await selectPhrase();
  await page.getByLabel('联想问题').fill('外婆的节日餐桌如何写成英文？');
  await page.getByText('先记下问题，之后再找原文').click();
  await paragraph.getByText('待补原文',{exact:false}).waitFor();
  await page.goto(url+'?classic=1');
  await page.getByText('快速收藏').click();
  await page.getByLabel('分享内容',{exact:true}).fill('外婆的节日餐桌。At every family gathering, Grandma sets an extra place at the table.');
  await page.getByText('保存分享内容',{exact:true}).click();
  await page.getByText('稍后再读',{exact:true}).click();
  await page.getByText('联想记录',{exact:true}).click();
  await page.getByRole('dialog').getByText('联想记录',{exact:true}).click();
  await page.getByRole('searchbox').fill('节日餐桌');
  await page.getByText('用新资料再找一次').click();
  await page.getByRole('button',{name:/关联这段原文.*Grandma/}).first().click();
  await page.getByText('回到提问处 ↗').click();
  await paragraph.locator('summary').waitFor();
  console.log('PASS 选文、检索、保存、重开、定位和删除');
} finally {
  console.log((await page.locator('body').innerText()).slice(0, 500));
  await browser.close();
}
