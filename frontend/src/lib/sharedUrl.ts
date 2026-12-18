import { normalizeUserWebUrlInput } from './userWebUrl';

export function sharedUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>"，。！？、【】]+/i);
  if (!match) return null;
  try {
    return normalizeUserWebUrlInput(match[0].replace(/[）】》」』.,!]+$/, ''));
  } catch {
    return null;
  }
}
