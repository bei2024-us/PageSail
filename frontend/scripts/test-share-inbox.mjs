// Emulate Capacitor events only. The Java receiver still needs a real Android test.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const browser = await chromium.launch({channel:'chrome'});
const page = await browser.newPage({viewport:{width:390,height:844}});
const url = 'http://127.0.0.1:5180/';
page.setDefaultTimeout(7000);
await page.route('**/*', r => {
  const target = r.request().url();
  return target.startsWith(url) && !target.startsWith(url+'api/') ? r.continue() : r.abort();
});
await page.addInitScript(() => {
  Object.defineProperty(navigator, 'onLine', { get: () => false });
  window.androidBridge = {};
  window.received = [];
  window.Capacitor = {
    PluginHeaders:[{ name:'PageSailShare', methods:[
      {name:'addListener',rtype:'callback'},
      ...['readChunk','release','removeListener','pasteText'].map(name=>({name,rtype:'promise'}))
    ]}],
    nativeCallback(plugin,method,options,cb) {
      window.share = cb;
      return 'listener';
    },
    async nativePromise(plugin,method,options) {
      if(method==='removeListener') return;
      if(method==='pasteText') return {text:'公众号文章 https://mp.weixin.qq.com/s/example'};
      window.received.push([method,options.token]);
      if(method==='readChunk') return window.received.length===2 ? {chunk:btoa('test PDF'),done:false} : {done:true};
    }
  };
});
try {
  await page.goto(url+'?classic=1');
  await page.waitForFunction(()=>typeof window.share==='function');
  await page.evaluate(()=>{
    window.share({token:'cancel',mime:'application/pdf'});
    window.share({token:'confirm',mime:'application/octet-stream',name:'第 1 讲.pdf'});
    window.share({text:'https://example.org/lecture',title:'课堂视频'});
  });
  await page.getByText('取消',{exact:true}).first().click();
  await page.getByText('第 1 讲.pdf').waitFor();
  await page.getByText('加入导入队列',{exact:true}).click();
  await page.getByText('完成',{exact:true}).click();
  await page.getByText('保存分享内容',{exact:true}).click();
  await page.getByText('完成',{exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.received),[
    ['release','cancel'],['readChunk','confirm'],['readChunk','confirm'],['release','confirm']
  ]);
  await page.getByText('快速收藏',{exact:true}).click();
  await page.getByText('从剪贴板粘贴').click();
  await page.getByText('已识别链接 · mp.weixin.qq.com').waitFor();
  await page.getByText('取消',{exact:true}).first().click();
  await page.reload();
  const saved = await page.evaluate(async()=>{
    const api = await import('/src/offline/uploadQueue.ts');
    const pending = api.readPendingUploads();
    const file = await api.readPendingFileBlob(pending.find(t=>t.kind==='file').id);
    return [file.name,file.type,await file.text(),pending.find(t=>t.kind==='text')?.payload.raw_content];
  });
  assert.deepEqual(saved,['第 1 讲.pdf','application/pdf','test PDF','课堂视频\n\nhttps://example.org/lecture']);
  console.log('PASS simulated Android cancel, file, link, offline reload');
} finally { await browser.close(); }
