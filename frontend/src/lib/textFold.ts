import type {
  L2BriefSegment,
  PrerequisiteConceptItem,
  StudyDifficultyItem,
  StudySkeletonItem,
} from '../api/studyGuides';
import { mathAwareExcerpt } from './mathText';

export type TextFoldLevel = 'l1_map' | 'l2_brief' | 'l3_full';

export type FoldReaderBlock = {
  id: string;
  kind: string;
  markdown: string;
  plainText: string;
};

const DISPLAY_MATH_RE = /\$\$[\s\S]+?\$\$/;
const FENCED_CODE_RE = /^```[\s\S]*?```$/;

export const extractCoreSentences = (rawText: string, maxSentences = 2): string => {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  if (DISPLAY_MATH_RE.test(trimmed) && trimmed.startsWith('$$')) {
    return trimmed;
  }
  if (FENCED_CODE_RE.test(trimmed)) {
    return trimmed;
  }
  // Split on Chinese sentence enders, English sentence enders followed by space/EOL, or newlines.
  const sentences = trimmed
    .split(/(?<=[。！？!?；;])|(?<=\.)(?=\s+|$)|\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (sentences.length <= maxSentences) {
    return trimmed;
  }
  return sentences.slice(0, maxSentences).join(' ');
};

export const buildL2BriefBlocks = (blocks: FoldReaderBlock[]): L2BriefSegment[] => {
  let headingPath = '';
  const result: L2BriefSegment[] = [];
  for (const block of blocks) {
    const raw = block.markdown.trim();
    if (!raw) continue;
    if (block.kind === 'heading' || /^#{1,4}\s+/.test(raw)) {
      headingPath = raw.replace(/^#{1,4}\s+/, '').trim();
      result.push({
        anchor_id: block.id,
        heading_path: headingPath,
        brief_text: raw,
        page_index: null,
      });
      continue;
    }
    const brief = extractCoreSentences(raw, 2);
    if (!brief) continue;
    result.push({
      anchor_id: block.id,
      heading_path: headingPath,
      brief_text: brief,
      page_index: null,
    });
  }
  return result;
};

const HARD_TERM_RE = /(定理|引理|证明|推导|公式|算法|假设|边界|反例|theorem|lemma|proof|algorithm|complexity|gradient)/i;
const ACRONYM_RE = /\b([A-Z]{2,8}(?:-[A-Z0-9]{1,6})?)\b/g;

export const buildLocalFallbackStudyMap = (
  title: string,
  blocks: FoldReaderBlock[],
): {
  skeleton: StudySkeletonItem[];
  difficulty_items: StudyDifficultyItem[];
  prerequisite_concepts: PrerequisiteConceptItem[];
} => {
  const skeleton: StudySkeletonItem[] = [];
  const difficulty_items: StudyDifficultyItem[] = [];
  const conceptSeen = new Set<string>();
  const prerequisite_concepts: PrerequisiteConceptItem[] = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const raw = block.markdown.trim();
    if (!raw) continue;
    if ((block.kind === 'heading' || /^#{1,4}\s+/.test(raw)) && skeleton.length < 12) {
      const heading = raw.replace(/^#{1,4}\s+/, '').trim();
      const next = blocks[i + 1];
      skeleton.push({
        heading,
        summary: next ? mathAwareExcerpt(extractCoreSentences(next.plainText || next.markdown, 1), 120, '') : '',
        anchor_id: block.id,
        page_index: null,
      });
    }
    if (DISPLAY_MATH_RE.test(raw) && difficulty_items.length < 10) {
      difficulty_items.push({
        title: '核心公式推导',
        reason: mathAwareExcerpt(raw.replace(/\s+/g, ' '), 90, ''),
        anchor_id: block.id,
        page_index: null,
        level: 'formula',
      });
    } else if (HARD_TERM_RE.test(block.plainText || raw) && difficulty_items.length < 10) {
      difficulty_items.push({
        title: '重点难点段落',
        reason: mathAwareExcerpt(extractCoreSentences(block.plainText || raw, 1), 90, ''),
        anchor_id: block.id,
        page_index: null,
        level: 'hard',
      });
    }
    if (prerequisite_concepts.length < 8) {
      const matches = (block.plainText || raw).matchAll(ACRONYM_RE);
      for (const m of matches) {
        const term = m[1];
        if (term === 'HTTP' || term === 'HTML' || term === 'JSON' || term === 'URL' || term === 'PDF') continue;
        if (conceptSeen.has(term)) continue;
        conceptSeen.add(term);
        prerequisite_concepts.push({
          concept: term,
          brief: '文中出现的专业缩写/前置概念',
        });
        if (prerequisite_concepts.length >= 8) break;
      }
    }
  }

  if (skeleton.length === 0 && blocks.length > 0) {
    skeleton.push({
      heading: title || '全文导览',
      summary: mathAwareExcerpt(extractCoreSentences(blocks[0].plainText || blocks[0].markdown, 1), 120, ''),
      anchor_id: blocks[0].id,
      page_index: null,
    });
  }

  return { skeleton, difficulty_items, prerequisite_concepts };
};
