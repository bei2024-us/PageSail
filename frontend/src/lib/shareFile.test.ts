import assert from 'node:assert/strict';
import test from 'node:test';
import { describeShare, readShareFile, sharedExtension } from './shareFile';

test('分享文件从分块恢复二进制，拒收空文件及不支持的类型', async () => {
  const chunks = ['AAE=', '/w=='];
  const file = await readShareFile('application/pdf', async () => chunks.length
    ? {chunk:chunks.shift(),done:false} : {done:true});
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())],[0,1,255]);
  assert.ok(file.name.endsWith('.pdf'));
  assert.equal(sharedExtension('constructor'),'');
  await assert.rejects(readShareFile('image/jpeg',async()=>({done:true})),/empty/);
  await assert.rejects(readShareFile('video/mp4',async()=>({done:true})),/unsupported/);
});

test('通用类型使用显示名称，校验扩展名并剔除路径', () => {
  const generic = {mime:'application/octet-stream'};
  assert.equal(describeShare({...generic,name:'../讲义.PDF'})?.name,'讲义.pdf');
  assert.equal(describeShare({...generic,name:'课件.ppt'})?.mime,'application/vnd.ms-powerpoint');
  assert.equal(describeShare({mime:'application/zip',name:'课件.pptx'})?.extension,'pptx');
  assert.equal(describeShare({...generic,providerMime:'application/pdf',name:'文件'})?.name,'文件.pdf');
  assert.equal(describeShare({...generic,name:'未知.zip'}),null);
  assert.equal(describeShare({mime:'application/pdf',name:'讲义.pdf.exe'}),null);
  assert.equal(describeShare(generic),null);
});
