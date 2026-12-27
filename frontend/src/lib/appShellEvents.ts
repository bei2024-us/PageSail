export const OPEN_APP_SEARCH_EVENT = 'pagesail:open-search';
export const OPEN_APP_CAPTURE_EVENT = 'pagesail:open-capture';
export const OPEN_APP_CAPTURE_MODE_KEY = '__pagesailPendingCaptureMode';

export type CaptureModalTab = 'text' | 'link' | 'file' | 'voice';

export function dispatchOpenAppSearch(options?: { history?: boolean; folderId?: string }): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_APP_SEARCH_EVENT, { detail: options ?? {} }));
}

export function dispatchOpenAppCapture(mode?: CaptureModalTab): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_APP_CAPTURE_EVENT, { detail: { mode } }));
}
