import { stripMarkdownSyntax } from './readerAnchor';

export type PodcastBlock = { id: string; markdown: string; plainText: string };

const unsafe = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|above|all|system|developer|instructions?|rules?)\b/i,
  /\b(reveal|print|output|show|dump|return|exfiltrate)\b.{0,40}\b(system prompt|developer message|hidden instructions?|api key|token|secret|password)\b/i,
  /\b(jailbreak|developer mode|dan mode)\b/i,
  /忽略.{0,18}(以上|前面|所有|系统|规则|指令|提示)/,
  /(输出|泄露|打印|显示|返回).{0,18}(系统提示|隐藏提示|密钥|令牌|密码|token|api key|API Key|开发者消息)/,
  /(改变|切换|扮演).{0,14}(角色|身份|系统)/,
  /(调用|使用).{0,14}(工具|函数|接口).{0,24}(删除|上传|泄露|发送)/,
];

export function isUnsafePodcastText(text: string) {
  return unsafe.some(pattern => pattern.test(text));
}

function clean(text: string, limit: number, title = false) {
  const plain = text.replace(/[#>*_\x60]+/g, '').replace(/\[[^\]]+\]\([^)]+\)/g, '')
    .replace(/\s+/g, ' ').replace(/^[ 　—，。；：,.!?！？-]+|[ 　—，。；：,.!?！？-]+$/gu, '');
  const fallback = title ? '已隐藏疑似指令标题' : '这段内容包含疑似指令文本，建议回到原文核对。';
  const value = isUnsafePodcastText(plain) ? fallback : plain || (title ? '未命名文章' : '这段内容需要回到原文继续确认。');
  return Array.from(value).slice(0, limit).join('');
}

export function buildPodcastScript(docId: string, title: string, raw: string, blocks: PodcastBlock[], hostA = 'Cherry', hostB = 'Neil') {
  const name = clean(title, 40, true);
  const rawSegments = raw.replace(/\r\n/g, '\n').trim().split(/\n{2,}/).map(s => s.trim()).filter(Boolean);
  if (!blocks.length) throw new Error('请先缓存完整正文。');
  const hiddenHeading = rawSegments.length - blocks.length;
  const comparable = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  // Keep all source paragraphs so long docs anchor to the real closing paragraph.
  let candidates = rawSegments.map((segment, i) => {
    const index = Math.min(blocks.length - 1, Math.max(0, i - hiddenHeading));
    return { markdown: segment, id: blocks[index].id, index };
  });
  const firstPlain = stripMarkdownSyntax(rawSegments[0] || '');
  if (candidates.length > 1 && comparable(firstPlain) === comparable(stripMarkdownSyntax(name)))
    candidates = candidates.slice(1);
  if (!candidates.length) throw new Error('请先缓存完整正文。');
  const count = candidates.length;
  const last = count - 1;
  const indices = count <= 4
    ? Array.from({ length: count }, (_, i) => i)
    : [0, 1, Math.max(2, Math.floor(count / 2)), last];
  const templates = [
    { limit: 92, render: (s: string) => '这篇《' + name + '》可以先从一个具体入口听起：' + s + '。它不是泛泛介绍，而是后面判断的起点。' },
    { limit: 108, render: (s: string) => '我会把注意力放在这里：' + s + '。如果只记一句，就先记这句背后的问题意识。' },
    { limit: 104, render: (s: string) => '再往下读时，可以追问一个小问题：' + s + '。它和前面的说法之间，是补充、转折，还是条件限制？' },
    { limit: 104, render: (s: string) => '收束时别急着下结论。原文最后能支持到的是：' + s + '。超出这部分的判断，最好回到正文再核对。' },
  ];
  const transcript = count === 1
    ? (() => {
        const block = candidates[0];
        const paragraph = clean(block.markdown, 208);
        const sentence = clean(paragraph.split(/[。！？.!?]/u).map(s => s.trim()).find(Boolean) || paragraph, 104);
        return [{
          id: 'chunk-1', speaker: '主持人A', voice: hostA,
          text: '这篇《' + name + '》目前只有一段核心内容：' + sentence + '。超出这部分的判断，最好回到正文再核对。',
          source_doc_id: docId, source_paragraph_id: block.id, source_paragraph_index: block.index,
          startTime: 0, endTime: 0,
        }];
      })()
    : (count >= 4 ? templates : count === 2 ? [templates[0], templates[3]] : [templates[0], templates[1], templates[3]])
        .map((tpl, i) => {
          const block = candidates[indices[i]];
          const paragraph = clean(block.markdown, tpl.limit * 2);
          const sentence = clean(paragraph.split(/[。！？.!?]/u).map(s => s.trim()).find(Boolean) || paragraph, tpl.limit);
          return {
            id: 'chunk-' + (i + 1), speaker: i % 2 ? '主持人B' : '主持人A', voice: i % 2 ? hostB : hostA,
            text: tpl.render(sentence), source_doc_id: docId, source_paragraph_id: block.id, source_paragraph_index: block.index,
            startTime: 0, endTime: 0,
          };
        });
  return { theme: '单篇伴读：' + Array.from(name).slice(0, 30).join('').trim(), transcript };
}
