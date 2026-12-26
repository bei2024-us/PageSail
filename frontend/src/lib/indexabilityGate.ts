import type { DocumentItem } from '../types/document';
import type { OpenMode } from './readerRagLocalFirst';

export type IndexabilityLevel = 'recommended' | 'caution' | 'blocked';

export type IndexabilityTone = 'green' | 'amber' | 'red';

export type ResolvedDocumentIndexability = {
  level: IndexabilityLevel;
  label: string;
  tone: IndexabilityTone;
  description: string;
  canForceIndex: boolean;
  isOverridden: boolean;
};

const IMAGE_SUFFIXES = new Set(['.png', '.jpg', '.jpeg', '.jp2', '.webp', '.gif', '.bmp']);

const hasImageSuffix = (fileName: string | null | undefined): boolean => {
  if (!fileName) return false;
  const trimmed = fileName.trim().toLowerCase();
  const dot = trimmed.lastIndexOf('.');
  if (dot < 0) return false;
  return IMAGE_SUFFIXES.has(trimmed.slice(dot));
};

export const isImageOrHandwrittenDocument = (
  doc: Pick<DocumentItem, 'document_type' | 'source_mime_type' | 'source_file_name'> | null | undefined,
): boolean => {
  if (!doc) return false;
  const docType = (doc.document_type || '').trim().toLowerCase();
  if (docType === 'image') return true;
  const mime = (doc.source_mime_type || '').trim().toLowerCase();
  if (mime.startsWith('image/')) return true;
  return hasImageSuffix(doc.source_file_name);
};

export const resolveDocumentIndexability = (
  doc:
    | Pick<
        DocumentItem,
        | 'document_type'
        | 'parse_status'
        | 'quality_status'
        | 'source_mime_type'
        | 'source_file_name'
        | 'parser_provider'
        | 'indexability_level'
        | 'indexability_override'
        | 'indexability_reason'
      >
    | null
    | undefined,
  openMode: OpenMode = 'library',
): ResolvedDocumentIndexability => {
  if (openMode !== 'library') {
    return {
      level: 'blocked',
      label: '仅限临时阅读（不入库）',
      tone: 'red',
      description: '仅本次查看或稍后处理的内容不会进入长期向量库，保护主库干净。',
      canForceIndex: false,
      isOverridden: false,
    };
  }

  if (!doc) {
    return {
      level: 'recommended',
      label: '推荐入库',
      tone: 'green',
      description: '内容结构清晰，默认可加入向量检索。',
      canForceIndex: false,
      isOverridden: false,
    };
  }

  const parseStatus = (doc.parse_status || '').trim().toLowerCase();
  const qualityStatus = (doc.quality_status || '').trim().toLowerCase();
  const docType = (doc.document_type || '').trim().toLowerCase();
  const parserProvider = (doc.parser_provider || '').trim().toLowerCase();
  const isOverridden = Boolean(doc.indexability_override);

  if (parseStatus === 'degraded' || qualityStatus === 'degraded') {
    return {
      level: 'blocked',
      label: '默认拦截（降级网页）',
      tone: 'red',
      description: doc.indexability_reason || '网页抓取质量不足或为受限页面，禁止进入长期向量库。',
      canForceIndex: false,
      isOverridden: false,
    };
  }

  let level: IndexabilityLevel | null = doc.indexability_level ?? null;
  if (!level) {
    if (isImageOrHandwrittenDocument(doc)) {
      level = 'blocked';
    } else if (
      docType === 'ppt' ||
      docType === 'pptx' ||
      docType === 'voice_note' ||
      (docType === 'pdf' && parserProvider === 'paddleocr')
    ) {
      level = 'caution';
    } else {
      level = 'recommended';
    }
  }

  if (level === 'blocked') {
    return {
      level: 'blocked',
      label: isOverridden ? '已强制入库（低置信度）' : '默认拦截（防污染）',
      tone: 'red',
      description:
        doc.indexability_reason ||
        (isOverridden
          ? '你已二次确认强制入库；该文档置信度较低，检索时请核对原文。'
          : '手写照片或低置信度内容默认关闭正文向量化；建议附「手写索引卡」检索原图。'),
      canForceIndex: parseStatus === 'ready' && !isOverridden,
      isOverridden,
    };
  }

  if (level === 'caution') {
    return {
      level: 'caution',
      label: '可选提示',
      tone: 'amber',
      description:
        doc.indexability_reason || '可能存在少量识别误差，建议先核对再用于精读问答。',
      canForceIndex: false,
      isOverridden: false,
    };
  }

  return {
    level: 'recommended',
    label: '推荐入库',
    tone: 'green',
    description: doc.indexability_reason || '原生文字或结构化文本，适合进入个人知识库检索。',
    canForceIndex: false,
    isOverridden: false,
  };
};

const splitKeywordText = (raw: string): string[] => {
  const parts: string[] = [];
  let start = 0;
  let i = 0;
  while (i < raw.length) {
    let end = -1;
    if (raw.startsWith('$$', i)) {
      const close = raw.indexOf('$$', i + 2);
      if (close >= 0) {
        i = close + 2;
        continue;
      }
    } else if (raw.startsWith('\\(', i)) {
      const close = raw.indexOf('\\)', i + 2);
      if (close >= 0) {
        i = close + 2;
        continue;
      }
    } else if (raw.startsWith('\\[', i)) {
      const close = raw.indexOf('\\]', i + 2);
      if (close >= 0) {
        i = close + 2;
        continue;
      }
    } else if (raw[i] === '$' && raw[i - 1] !== '\\') {
      const close = raw.indexOf('$', i + 1);
      if (close >= 0) {
        i = close + 1;
        continue;
      }
    }
    if (/[,，、;\n\r/]/.test(raw[i])) end = i;
    if (end >= 0) {
      parts.push(raw.slice(start, end));
      start = i + 1;
    }
    i += 1;
  }
  parts.push(raw.slice(start));
  return parts;
};

export const normalizeCardKeywords = (raw: string | string[]): string[] => {
  const parts = Array.isArray(raw) ? raw : splitKeywordText(raw);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of parts) {
    const cleaned = part.trim().slice(0, 64);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 12) break;
  }
  return result;
};

export const validateHandwrittenCardInput = (input: {
  title: string;
  confirmed: boolean;
  allowRagIndex: boolean;
}): string | null => {
  if (!input.title.trim()) {
    return '请填写索引卡标题';
  }
  if (input.allowRagIndex && !input.confirmed) {
    return '请先勾选「我已人工核对」，再允许加入个人库搜索（RAG）';
  }
  return null;
};
