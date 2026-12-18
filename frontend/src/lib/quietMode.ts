// The previous workspace remains available for local comparisons and regression tests.
export const classic = import.meta.env?.VITE_PRACTICE === 'true' ||
  (import.meta.env?.DEV && typeof location !== 'undefined' && new URLSearchParams(location.search).get('classic') === '1');
