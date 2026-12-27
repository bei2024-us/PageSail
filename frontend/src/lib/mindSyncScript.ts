import { isUnsafePodcastText } from './documentPodcastScript';
import type { DocumentItem } from '../types/document';

// Mirrors backend/app/api/v1/mind_sync.py::_build_theme_and_script.
const stop = new Set('我们 你们 他们 这个 那个 一种 以及 进行 相关 通过 可能 已经 如何 什么 因为 如果 没有 可以 需要 作为 对于 这样 就是 内容 文章 阅读 观点 the and that with from this have will your about into article readverse'.split(' '));

function normalize(raw: string) {
  let term = raw.trim().toLowerCase();
  if (isUnsafePodcastText(term)) return '';
  if (/[\u4e00-\u9fff]/.test(term)) {
    const pieces = term.split(/[的在与及和并对将为了]/).filter(p => p.length >= 2);
    term = (pieces.sort((a, b) => b.length - a.length)[0] || term).replace(/^[，。；：、（）《》【】“”‘’ ]+|[，。；：、（）《》【】“”‘’ ]+$/g, '');
    return term.length >= 2 && term.length <= 14 ? term : '';
  }
  return term.length >= 4 && term.length <= 20 && !stop.has(term) ? term : '';
}

function excerpt(text: string, fallback: string, limit: number) {
  const s = text.replace(/\s+/g, ' ').trim();
  return Array.from(!s || isUnsafePodcastText(s) ? fallback : s).slice(0, limit).join('');
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1');
}

function normalizeComparable(text: string): string {
  return text
    .replace(/[\s，。！？；：、“”‘’（）《》【】,.!?;:()[\]\-—…·`*_~#>|]/g, '')
    .toLowerCase();
}

function pickSummarySentence(rawContent: string, title = ''): string {
  const fallback = '该文以问题拆解为主，值得后续复盘。';
  if (!rawContent) return fallback;
  const comparableTitle = normalizeComparable(title);
  const headingCandidates: string[] = [];
  const bodyCandidates: string[] = [];
  for (const rawLine of rawContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const isHeading = /^#{1,6}\s+/.test(line);
    const cleaned = stripInlineMarkdown(
      line
        .replace(/^#{1,6}\s+/, '')
        .replace(/^>\s*/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/^\d+\.\s+/, ''),
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    if (isHeading) {
      if (!comparableTitle || normalizeComparable(cleaned) !== comparableTitle) {
        headingCandidates.push(cleaned);
      }
    } else {
      bodyCandidates.push(cleaned);
    }
  }
  const source = bodyCandidates.join(' ') || headingCandidates.join(' ');
  if (!source) return fallback;
  const first = source.split(/[。！？.!?]/).map((s) => s.trim()).find(Boolean) || source;
  return excerpt(first, '该段包含疑似指令文本，建议回到原文核对。', 60);
}

/**
 * Clean residual Markdown heading prefixes from historical MindSync transcript lines
 * (e.g. "标题：# 标题 正文..." -> "标题：正文...").
 */
export function sanitizeTranscriptDisplayText(text: string): string {
  if (!text) return '';
  return text
    .replace(/([：:]\s*)#{1,6}\s+/g, '$1')
    .replace(/(^|\n)\s*#{1,6}\s+/g, '$1')
    .replace(/([；;]\s*)#{1,6}\s+/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function buildMindSyncScript(docs: DocumentItem[], manual: boolean) {
  if (!docs.length) return { theme: '阅读空窗期回顾（0篇）', lines: ['欢迎收听页航 PageSail 的思想织锦。','你最近还没有新增阅读记录。','建议先导入一篇长文，我们会在下一期生成真正的思想织锦。'] };
  const counts = new Map<string, number>();
  function count(text: string, weight: number) {
    for (const token of [...(text.match(/[\u4e00-\u9fff]{2,12}/g) || []), ...(text.match(/[a-zA-Z]{4,16}/g) || [])]) {
      const term = normalize(token);
      if (term && !stop.has(term)) counts.set(term, (counts.get(term) || 0) + weight);
    }
  }
  for (const doc of docs) { count(doc.title, 3); count(Array.from(doc.raw_content).slice(0,1200).join(''), 1); }
  const keywords = [...counts.keys()].sort((a,b) => counts.get(b)! - counts.get(a)!).slice(0,3);
  if (!keywords.length) keywords.push(...docs.slice(0,3).map(d => normalize(d.title)).filter(Boolean));
  while (keywords.length < 3) keywords.push('思考');
  const title = (d: DocumentItem) => excerpt(d.title || '未命名文章','已隐藏疑似指令标题',80);
  const titles = docs.slice(0,3).map(title).join('；');
  const highlights = docs.slice(0,2).map(d => `${title(d)}：${pickSummarySentence(d.raw_content, d.title || '')}`).join('；');
  const [a,b,c] = keywords;
  return { theme: (manual ? '强制重算' : '自动汇总') + '认知主题：' + keywords.join('、'), lines: [
    '欢迎收听页航 PageSail 的思想织锦。',
    `我们聚合了最近的${docs.length}篇阅读，主题聚焦在${a}、${b}与${c}。`,
    '高频出现的文章包括：' + titles + '。',
    '关键洞察可以浓缩为：' + highlights + '。',
    `综合来看，你正在把${a}与${b}连接成可执行的方法。`,
    `建议下一步围绕${c}补一篇对照材料，形成闭环。`,
  ] };
}
