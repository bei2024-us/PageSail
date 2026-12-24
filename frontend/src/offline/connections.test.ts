import test from 'node:test';
import assert from 'node:assert/strict';
import { samples } from '../lib/experience.mjs';
import {
  buildConnections,
  extractTermAliasPair,
  isLikelyMathOrAssignmentEquation,
  matchesTermPhrase,
} from './connections';

const docs = samples.map((doc, i) => ({ ...doc, id: String(i), device_uuid: 'me', created_at: null }));

test('中文选文通过自己的词条指向纯英文材料，删除词条后不臆造翻译', () => {
  const query = '向世界介绍中国传统文化';
  const [hit] = buildConnections(docs, 'me', '3')(query);
  assert.equal(hit.via?.docId, '5');
  assert.equal(hit.docId, '4');
  assert.match(hit.excerpt, /Short films/);
  assert.equal(buildConnections(docs.slice(0, 5), 'me', '3')(query).length, 0);
});

test('设备不匹配、降级或仅有预览的词条不能充当桥梁', () => {
  for (const override of [{device_uuid:'other'}, {parse_status:'degraded'}, {content_is_preview:true}]) {
    const subset = [...docs.slice(0, 5), { ...docs[5], ...override }];
    assert.equal(buildConnections(subset, 'me', '3')('传统文化').length, 0);
  }
});

test('缓存案例关联到另一篇的具体段落，排除本文', () => {
  const result = buildConnections(docs, 'me', '0')(samples[0].raw_content.split('\n\n')[2]);
  assert.equal(result[0].docId, '1');
  assert.match(result[0].excerpt, /请求 A/);
  assert.ok(result.every(item => item.docId !== '0'));
});

test('PEFT 词条在中英文双向及有无标点写法下均可命中，且仅含 LoRA 的文章不误命中', () => {
  const glossary = {
    id: 'glossary-peft',
    device_uuid: 'me',
    title: '术语表',
    raw_content: 'PEFT = 参数高效微调',
    created_at: null,
  };
  const noPunctDoc = {
    id: 'zh-no-punct',
    device_uuid: 'me',
    title: '中文讲义（无标点）',
    raw_content: '参数高效微调旨在减少训练参数量，同时保持下游任务效果。',
    created_at: null,
  };
  const withPunctDoc = {
    id: 'zh-with-punct',
    device_uuid: 'me',
    title: '中文讲义（有标点）',
    raw_content: '参数高效微调，旨在减少训练参数量，适合资源受限设备。',
    created_at: null,
  };
  const enDoc = {
    id: 'en-peft',
    device_uuid: 'me',
    title: 'English Paper',
    raw_content: 'We evaluate PEFT on vision backbones for low-cost adaptation.',
    created_at: null,
  };
  const loraOnlyDoc = {
    id: 'lora-only',
    device_uuid: 'me',
    title: 'LoRA 笔记',
    raw_content: 'LoRA injects low-rank matrices into attention layers.',
    created_at: null,
  };
  const library = [glossary, noPunctDoc, withPunctDoc, enDoc, loraOnlyDoc];

  const fromEnUpper = buildConnections(library, 'me', 'current')('How does PEFT adapt vision models?');
  const fromEnUpperIds = new Set(fromEnUpper.filter((h) => h.via?.docId === 'glossary-peft').map((h) => h.docId));
  assert.ok(fromEnUpperIds.has('zh-no-punct'));
  assert.ok(fromEnUpperIds.has('zh-with-punct'));
  assert.ok(!fromEnUpperIds.has('lora-only'));

  const fromEnLower = buildConnections(library, 'me', 'current')('peft');
  const fromEnLowerIds = new Set(fromEnLower.filter((h) => h.via?.docId === 'glossary-peft').map((h) => h.docId));
  assert.ok(fromEnLowerIds.has('zh-no-punct'));
  assert.ok(fromEnLowerIds.has('zh-with-punct'));

  const fromZh = buildConnections(library, 'me', 'current')('参数高效微调适合什么场景？');
  const fromZhIds = new Set(fromZh.filter((h) => h.via?.docId === 'glossary-peft').map((h) => h.docId));
  assert.ok(fromZhIds.has('en-peft'));
  assert.ok(!fromZhIds.has('lora-only'));
});

test('英文缩写启用词边界校验，XPEFT1 / PEFT2024 / SUPERPEFT 在查询侧与目标侧均不误命中', () => {
  assert.equal(matchesTermPhrase('用peft微调', 'peft'), true);
  assert.equal(matchesTermPhrase('peft lora', 'peft'), true);
  assert.equal(matchesTermPhrase('peft', 'peft'), true);
  assert.equal(matchesTermPhrase('xpeft1', 'peft'), false);
  assert.equal(matchesTermPhrase('peft2024', 'peft'), false);
  assert.equal(matchesTermPhrase('superpeft', 'peft'), false);

  const glossary = {
    id: 'glossary-peft',
    device_uuid: 'me',
    title: '术语表',
    raw_content: 'PEFT = 参数高效微调',
    created_at: null,
  };
  const falseTarget = {
    id: 'false-target',
    device_uuid: 'me',
    title: '编号文档',
    raw_content: 'Experiment ID XPEFT1 and PEFT2024 and SUPERPEFT completed.',
    created_at: null,
  };
  const realTarget = {
    id: 'real-target',
    device_uuid: 'me',
    title: '中文讲义',
    raw_content: '参数高效微调旨在降低微调成本。',
    created_at: null,
  };
  const search = buildConnections([glossary, falseTarget, realTarget], 'me', 'current');
  assert.equal(search('XPEFT1').filter((h) => h.via?.docId === 'glossary-peft').length, 0);
  assert.equal(search('PEFT2024').filter((h) => h.via?.docId === 'glossary-peft').length, 0);
  assert.equal(search('SUPERPEFT').filter((h) => h.via?.docId === 'glossary-peft').length, 0);
  assert.equal(
    search('参数高效微调').filter((h) => h.via?.docId === 'glossary-peft' && h.docId === 'false-target').length,
    0,
  );
});

test('数学公式与代码赋值不被识别为同义词条，含连字符英文术语正常识别', () => {
  const excludedLines = [
    'x = y + 1',
    'a + b = c',
    'f(x) = x^2 + 1',
    'α = β + 1',
    'lr = 1e-4',
    'batch_size = 32',
    'top_k = 5',
    '10 = 5 + 5',
    'flag = true',
    'result = None',
    'x == y',
    'a := b',
    'total = count - 1',
    'ratio = a / b',
    'loss = $\\sum x$',
  ];
  for (const line of excludedLines) {
    assert.equal(extractTermAliasPair(line), null, `应排除公式或赋值: ${line}`);
  }
  assert.equal(isLikelyMathOrAssignmentEquation('Parameter-Efficient Fine-Tuning', '参数高效微调'), false);
  assert.deepEqual(extractTermAliasPair('Parameter-Efficient Fine-Tuning = 参数高效微调'), {
    left: 'parameter efficient fine tuning',
    right: '参数高效微调',
  });
  assert.deepEqual(extractTermAliasPair('PEFT = 参数高效微调'), {
    left: 'peft',
    right: '参数高效微调',
  });
  assert.deepEqual(extractTermAliasPair('PEFT (LoRA) = 低秩微调'), {
    left: 'peft lora',
    right: '低秩微调',
  });

  const mixedDoc = {
    id: 'math-doc',
    device_uuid: 'me',
    title: '公式笔记',
    raw_content: excludedLines.join('\n'),
    created_at: null,
  };
  const targetDoc = {
    id: 'target-doc',
    device_uuid: 'me',
    title: '目标笔记',
    raw_content: 'We compare y + 1 and count - 1 and 1e-4 across experiments.',
    created_at: null,
  };
  const hits = buildConnections([mixedDoc, targetDoc], 'me', 'current')('x = y + 1 lr batch_size');
  assert.ok(hits.every((h) => !h.via));
});
