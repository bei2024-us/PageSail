import { askReaderQaLocalFirst } from '../api/readerQa';

export function splitDirections(answer: string): string[] {
  const body = answer.split(/\n\s*[*#\s]*来源\s*[：:]/)[0].trim();
  if (!body) throw new Error('没有生成探索方向，请重试');
  const parts = body.split(/(?:^|\n)\s*(?:[-•]|\d+[.、）)]|方向[一二三123][：:])\s*/);
  return (parts.length > 1 ? parts.slice(1) : parts).map(item => item.trim()).filter(Boolean).slice(0, 3);
}

export function articleSample(context: string) {
  const text = context.replace(/\s+/g, ' ').trim();
  if (text.length <= 420) return text;
  const mid = Math.floor(text.length / 2);
  return [text.slice(0, 158), text.slice(mid - 63, mid + 63), text.slice(-126)].join(' … ');
}

export const angles = {
  '找盲点': '分别找隐含前提、反例和未验证的结论',
  '补基础': '找理解材料前需补的概念，说明缺它容易误解什么',
  '换场景': '找其他领域的具体应用，指出相似处和不能照搬的条件',
};

export type Angle = keyof typeof angles;
export async function explore(docId: string, context: string, question = '', angle: Angle = '找盲点') {
  const result = await askReaderQaLocalFirst({
    current_doc_id: docId, current_paragraph_id: 'explore',
    current_paragraph_text: articleSample(context),
    neighbor_paragraphs: [], rag_hits: [],
    question: Array.from('根据材料' + angles[angle] + '。给三个不同的探索方向，每行用1. 2. 3. 开头，写具体问题、补充线索和检索词。推测需标明，不虚构来源。' +
      (question ? '围绕我的问题：' + question : '')).slice(0, 240).join(''),
    answer_length: 'detailed',
  });
  return splitDirections(result.answer);
}

// Only an explicit save with the checkbox enabled schedules a request.
let pending: string | null = null;
export function scheduleExploration(docId: string) { pending = docId; }
export function takeExploration(docId: string) {
  if (pending !== docId) return false;
  pending = null;
  return true;
}

export function scheduledFor(docId:string) { return pending === docId; }
