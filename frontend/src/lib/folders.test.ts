import test from 'node:test';
import assert from 'node:assert/strict';
import {fileItems, nameFolder, removeFolder, loadFiling} from './folders';

const initial = {folders:[],locations:{}};
test('整理和修改文件夹名称不影响原文，删除后回到待整理',()=>{
  const one = nameFolder(initial,'a','  学习 ');
  assert.equal(one.folders[0].name,'学习');
  assert.throws(()=>nameFolder(one,'b','学习'));
  assert.throws(()=>nameFolder(one,'c','待整理'));
  assert.throws(()=>nameFolder(one,'c','  '));
  const two = nameFolder(one,'b','摘录');
  const moved = fileItems(two,['1','2','3'],'a');
  const split = fileItems(moved,['1'],'b');
  const renamed = nameFolder(split,'a','课程');
  assert.deepEqual(renamed.locations,{'1':'b','2':'a','3':'a'});
  assert.deepEqual(removeFolder(renamed,'a').locations,{'1':'b'});
  assert.deepEqual(fileItems(split,['1'],'').locations,{'2':'a','3':'a'});
  assert.throws(()=>fileItems(two,['1'],'missing'));
  assert.deepEqual(initial.locations,{});
});

test('不同设备的分类独立，异常存储不能被空目录覆盖',()=>{
  const stored = nameFolder(initial,'a','课程');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:(key:string)=>
    key==='one'?JSON.stringify(stored):key==='bad'?'{}':null}});
  try {
    assert.deepEqual(loadFiling('one',initial),stored);
    assert.deepEqual(loadFiling('two',initial),initial);
    assert.throws(()=>loadFiling('bad',initial));
  } finally {Reflect.deleteProperty(globalThis,'localStorage');}
});
