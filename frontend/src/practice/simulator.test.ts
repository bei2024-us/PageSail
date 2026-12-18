import assert from 'node:assert/strict';
import test from 'node:test';
import { audit, contrast, defaults, runBound, runStock, simulate } from './simulator';

test('同样的库存，调换读取时机可复现或避免超卖', () => {
  assert.equal(runStock(1,'ABAB',0).actual,2);
  assert.equal(runStock(1,'AABB',0).actual,1);
  assert.equal(runStock(1,'ABAB',1).ok,false);
  assert.equal(runStock(1,'ABAB',2).actual,1);
  assert.deepEqual([0,1,2].map(s => audit('stock',s).failed),[12,4,0]);
});

test('反例按长度枚举，覆盖死循环、重复值、空数组和尾端插入', () => {
  assert.deepEqual(audit('bound',0).first.a, [0,0]);
  assert.equal(runBound([0],1,1).actual,null);
  assert.equal(runBound([],1,2).actual,0);
  assert.equal(runBound([1,2,3],4,2).actual,3);
  assert.equal(runBound([1,2,2],2,2).actual,1);
  assert.equal(audit('bound',2).total,1260);
  assert.equal(audit('bound',2).failed,0);
});

test('对照仅修改输入，仍执行原策略，翻转验证结果', () => {
  for (const mode of ['stock','bound'] as const) {
    const result = contrast(mode,defaults,0);
    assert.ok(result);
    assert.notEqual(simulate(mode,defaults,0).ok,simulate(mode,result.example,0).ok);
    assert.equal(contrast(mode,defaults,2),undefined);
  }
});
