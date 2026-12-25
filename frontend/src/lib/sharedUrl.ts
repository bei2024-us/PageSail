import { normalizeUserWebUrlInput } from './userWebUrl';

const MARKDOWN_IMAGE_PATTERN = /!\[[^\]]*\]\([^)]*\)/g;
const URL_PATTERN = /https?:\/\/[^\s<>"'()[\]，。！？、【】]+/gi;
const INTERNAL_OSS_ASSET_PREFIXES = ['/mineru-images/', '/sources/', '/podcasts/', '/voice-notes/'];
const ALIYUN_OSS_HOST_PATTERN = /(^|\.)oss-[a-z0-9-]+\.aliyuncs\.com$/i;

function isInternalOssAssetUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const pathname = parsed.pathname.toLowerCase();
    const hasAssetPrefix = INTERNAL_OSS_ASSET_PREFIXES.some((prefix) => pathname.includes(prefix));
    if (!hasAssetPrefix) return false;
    return ALIYUN_OSS_HOST_PATTERN.test(parsed.hostname) || parsed.hostname.endsWith('.aliyuncs.com');
  } catch {
    return false;
  }
}

export function sharedUrl(text: string): string | null {
  const withoutImages = text.replace(MARKDOWN_IMAGE_PATTERN, ' ');
  URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_PATTERN.exec(withoutImages)) !== null) {
    const candidate = match[0].replace(/[）】》」』.,!]+$/, '');
    if (!candidate || isInternalOssAssetUrl(candidate)) {
      continue;
    }
    try {
      return normalizeUserWebUrlInput(candidate);
    } catch {
      continue;
    }
  }
  return null;
}
