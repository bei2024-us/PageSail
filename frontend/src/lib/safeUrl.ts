const SAFE_ABSOLUTE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

const fallbackBaseUrl = 'https://readverse.local/';

export const sanitizeExternalHref = (value?: string | null): string | undefined => {
  const raw = value?.trim();
  if (!raw) {
    return undefined;
  }
  if (raw.startsWith('#')) {
    return raw;
  }

  const base =
    typeof window !== 'undefined' && window.location?.href
      ? window.location.href
      : fallbackBaseUrl;
  const baseUrl = new URL(base);

  try {
    const parsed = new URL(raw, baseUrl);
    if (!SAFE_ABSOLUTE_PROTOCOLS.has(parsed.protocol)) {
      return undefined;
    }

    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
      if (parsed.origin !== baseUrl.origin) {
        return undefined;
      }
      const normalized = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (
        normalized.startsWith('//')
        || parsed.pathname.startsWith('//')
        || /^\/(?:\.\.?\/)+\//.test(parsed.pathname)
      ) {
        return undefined;
      }
      return normalized;
    }

    return parsed.toString();
  } catch {
    return undefined;
  }
};
