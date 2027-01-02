import type { DocumentItem } from '../types/document';

export type DegradedDocumentNotice = {
  reasonCode: string | null;
  reasonText: string | null;
  friendlyLabel: string;
};

type DegradedStatusFields = Pick<DocumentItem, 'parse_status' | 'quality_status'>;

const DEGRADED_REASON_LABELS: Record<string, string> = {
  login_required: '目标页面需要登录后才能查看正文',
  captcha_required: '目标页面需要人机验证，未抓到有效正文',
  access_denied: '目标站点拒绝访问，未抓到有效正文',
  not_found: '目标网页不存在或已被删除',
  javascript_shell: '目标页面依赖浏览器脚本渲染，未抓到有效正文',
  anti_bot: '目标站点开启了反爬安全检查，未抓到有效正文',
  upstream_rate_limited: '目标站点限流，本次抓取结果不是有效正文',
  upstream_server_error: '目标站点服务异常，本次抓取结果不是有效正文',
  too_short: '抓到的正文过短，可能不是有效文章正文',
  boilerplate_heavy: '页面导航/推荐等噪声占比过高，疑似非正文内容',
  duplicate_lines: '页面重复内容占比过高，疑似导航页或异常抓取',
};

const DEFAULT_DEGRADED_LABEL = '未能完整抓取网页正文';

export const isDegradedDocument = (
  document: DegradedStatusFields | null | undefined,
): boolean => {
  if (!document) {
    return false;
  }
  const parseStatus = document.parse_status?.trim().toLowerCase() || '';
  const qualityStatus = document.quality_status?.trim().toLowerCase() || '';
  return parseStatus === 'degraded' || qualityStatus === 'degraded';
};

export const resolveDegradedReasonLabel = (
  reasonCode: string | null | undefined,
): string => {
  const normalized = reasonCode?.trim().toLowerCase() || '';
  return DEGRADED_REASON_LABELS[normalized] || DEFAULT_DEGRADED_LABEL;
};

// 降级占位正文由后端 build_degraded_web_markdown 生成，包含「- 原因：xxx」「- 原因码：xxx」两行。
// documents 列表接口现已返回结构化 quality_reason_code（见迁移 009），resolveDegradedNotice 优先用它；
// 此处从占位正文回读仅作兜底，供该列存在之前导入的旧降级文档使用。
export const extractDegradedMetaFromContent = (
  rawContent: string | null | undefined,
): { reason: string | null; reasonCode: string | null } => {
  if (!rawContent) {
    return { reason: null, reasonCode: null };
  }
  let reason: string | null = null;
  let reasonCode: string | null = null;
  for (const rawLine of rawContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    const reasonCodeMatch = line.match(/^[-*]\s*原因码[:：]\s*(.+)$/);
    if (reasonCodeMatch) {
      const value = reasonCodeMatch[1].trim();
      reasonCode = value && value !== 'unknown' ? value : reasonCode;
      continue;
    }
    const reasonMatch = line.match(/^[-*]\s*原因[:：]\s*(.+)$/);
    if (reasonMatch) {
      reason = reasonMatch[1].trim() || reason;
    }
  }
  return { reason, reasonCode };
};

export const resolveDegradedNotice = (
  document:
    | (DegradedStatusFields & Pick<DocumentItem, 'raw_content' | 'quality_reason_code'>)
    | null
    | undefined,
): DegradedDocumentNotice | null => {
  if (!document || !isDegradedDocument(document)) {
    return null;
  }
  const extracted = extractDegradedMetaFromContent(document.raw_content);
  const reasonCode = document.quality_reason_code?.trim() || extracted.reasonCode;
  return {
    reasonCode: reasonCode || null,
    reasonText: extracted.reason,
    friendlyLabel: resolveDegradedReasonLabel(reasonCode),
  };
};
