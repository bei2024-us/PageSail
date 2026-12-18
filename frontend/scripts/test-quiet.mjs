import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome'});
const url='http://127.0.0.1:5181/';
try{
for(const width of [390,1180]){
 const page=await browser.newPage({viewport:{width,height:870},deviceScaleFactor:0.8});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.setDefaultTimeout(5500);
 await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
 const click=t=>page.getByText(t,{exact:true}).first().click();
 const btn=t=>page.getByRole('button',{name:t,exact:true}).first().click();
 const shot=async tag=>{
   await page.waitForTimeout(350);
   await page.screenshot({path:'artifacts/quiet-'+tag+width+'.png',animations:'disabled'});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 };
 try {
  await page.goto(url);
  await page.getByText('后端开发',{exact:true}).first().waitFor();
  await shot('home');
  await page.locator('.q-folder').filter({hasText:'后端开发'}).click();
  await shot('folder');
  await page.goBack();
  await page.locator('.q-folder').filter({hasText:'后端开发'}).click();
  await click('选择');await click('全选');await click('移动 3 项');
  await click('新建文件夹');await page.getByLabel('文件夹名称').fill('归档测试');await click('保存');
  await page.reload();await page.locator('.q-folder').filter({hasText:'归档测试'}).click();await btn('整理文件夹');await click('重命名');
  await page.getByLabel('文件夹名称').fill('并发学习');await click('保存');
  await btn('整理文件夹');await click('删除文件夹');await click('仅删除文件夹');
  await page.locator('.q-folder').filter({hasText:'待整理'}).click();
  await click('为什么改了价格，页面还是旧的？');
  await page.getByText(/相关收藏 ·/).first().waitFor();await shot('reader');
  await page.getByText(/相关收藏 ·/).first().click();
  await page.getByLabel('留给自己的问题').fill('哪个请求最后写入？');await click('留下双向联想');
  await page.locator('summary').filter({hasText:'哪个请求'}).first().waitFor();
  await click('联想');await click('找可对照的资料');await click('保留方向');
  await btn('更多阅读工具');await click('AI 问答');await page.getByText('Reader AI 问答',{exact:true}).waitFor();
  await page.goto(url);await click('联想记录');await page.getByText('哪个请求最后写入？',{exact:true}).first().waitFor();await btn('关闭搜索');
  await btn('收藏');await shot('add');await click('快速收藏');
  await page.getByLabel('分享内容',{exact:true}).fill('新收藏的资料：共享资料测试');await click('保存分享内容');await click('稍后再读');
  await page.locator('.q-folder').filter({hasText:'待整理'}).click();await page.getByText(/新收藏的资料/).first().waitFor();
  await btn('我的书架');
  await btn('收藏');
  await page.locator('input[type=file]').first().setInputFiles({name:'旅途.md', mimeType:'text/markdown',buffer:Buffer.from('沿着湖边走了很久。')});
  await page.getByText('旅途.md',{exact:true}).first().waitFor();
  await btn('更多');await click('深色模式');await shot('dark');
  assert.deepEqual(errors,[]);
  console.log('PASS quiet',width);
 }catch(e){console.log(errors,(await page.locator('body').innerText()).slice(0,600));throw e;}
}
}finally{await browser.close()}
