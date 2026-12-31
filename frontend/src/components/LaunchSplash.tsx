import { useEffect, useRef } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

export const LAUNCH_SPLASH_SESSION_KEY = 'pagesail_splash_shown_v1';
export const LAUNCH_SPLASH_DURATION_MS = 2550;
export const LAUNCH_SPLASH_REDUCED_MS = 1200;

export function shouldShowLaunchSplash(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('splash') === '1') return true;
  } catch {
    // Ignore malformed query strings in constrained WebViews.
  }
  try {
    return window.sessionStorage.getItem(LAUNCH_SPLASH_SESSION_KEY) !== '1';
  } catch {
    return false;
  }
}

export function markLaunchSplashShown(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(LAUNCH_SPLASH_SESSION_KEY, '1');
  } catch {
    // Ignore storage quota/security errors.
  }
}

const EASE_ARRIVE: [number, number, number, number] = [0.16, 1, 0.3, 1];

export function LaunchSplash({
  open,
  onComplete,
}: {
  open: boolean;
  onComplete: () => void;
}) {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const dialogRef = useRef<HTMLDialogElement>(null);
  const skipBtnRef = useRef<HTMLButtonElement>(null);
  const dismissedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const dismiss = () => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    markLaunchSplashShown();
    onCompleteRef.current();
  };

  useEffect(() => {
    if (!open) return;
    dismissedRef.current = false;
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
    skipBtnRef.current?.focus({ preventScroll: true });

    const holdMs = prefersReducedMotion ? LAUNCH_SPLASH_REDUCED_MS : LAUNCH_SPLASH_DURATION_MS;
    const timer = window.setTimeout(() => {
      dismiss();
    }, holdMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [open, prefersReducedMotion]);

  return (
    <AnimatePresence
      onExitComplete={() => {
        const dialog = dialogRef.current;
        if (dialog?.open) {
          if (typeof dialog.close === 'function') {
            dialog.close();
          } else {
            dialog.removeAttribute('open');
          }
        }
      }}
    >
      {open && (
        <motion.dialog
          ref={dialogRef}
          open={typeof window === 'undefined' ? true : undefined}
          key="pagesail-launch-splash"
          aria-modal="true"
          aria-label="页航启动动画"
          data-testid="launch-splash"
          onCancel={(event) => {
            event.preventDefault();
            dismiss();
          }}
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={
            prefersReducedMotion
              ? { opacity: 0, transition: { duration: 0.25, ease: 'easeOut' } }
              : { opacity: 0, y: -10, transition: { duration: 0.45, ease: EASE_ARRIVE } }
          }
          className="fixed inset-0 z-[120] m-0 flex h-dvh w-screen max-h-none max-w-none flex-col items-center justify-center overflow-hidden border-0 p-0 select-none backdrop:bg-transparent"
          style={{
            backgroundColor: 'var(--ps-bg)',
            color: 'var(--ps-ink)',
            backgroundImage:
              'radial-gradient(circle at 50% 44%, color-mix(in srgb, var(--ps-accent-soft) 72%, transparent) 0%, transparent 56%)',
          }}
        >
          <button
            ref={skipBtnRef}
            type="button"
            onClick={dismiss}
            aria-label="跳过启动动画"
            className="fixed right-5 top-5 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border px-4 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
            style={{
              borderColor: 'var(--ps-border-strong)',
              backgroundColor: 'color-mix(in srgb, var(--ps-surface) 82%, transparent)',
              color: 'var(--ps-ink-secondary)',
            }}
          >
            跳过
          </button>

          <div className="relative flex flex-col items-center px-6 text-center">
            {/* Emblem with concentric water ripple + sailboat reveal */}
            <div className="relative flex h-32 w-32 items-center justify-center">
              {!prefersReducedMotion && (
                <>
                  <motion.span
                    aria-hidden="true"
                    initial={{ scale: 0.72, opacity: 0 }}
                    animate={{ scale: 1.28, opacity: [0, 0.38, 0] }}
                    transition={{ duration: 1.4, ease: EASE_ARRIVE, times: [0, 0.35, 1] }}
                    className="absolute inset-2 rounded-full border"
                    style={{ borderColor: 'var(--ps-accent)' }}
                  />
                  <motion.span
                    aria-hidden="true"
                    initial={{ scale: 0.8, opacity: 0 }}
                    animate={{ scale: 1.16, opacity: [0, 0.25, 0] }}
                    transition={{ duration: 1.6, delay: 0.25, ease: EASE_ARRIVE, times: [0, 0.35, 1] }}
                    className="absolute inset-4 rounded-full border"
                    style={{ borderColor: 'var(--ps-warm)' }}
                  />
                </>
              )}

              <motion.div
                initial={prefersReducedMotion ? { opacity: 1 } : { scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: prefersReducedMotion ? 0.2 : 0.55, ease: EASE_ARRIVE }}
                className="relative flex h-[92px] w-[92px] items-center justify-center rounded-[26px] border"
                style={{
                  backgroundColor: 'var(--ps-accent-soft)',
                  borderColor: 'color-mix(in srgb, var(--ps-accent) 22%, transparent)',
                  boxShadow: '0 18px 42px -18px color-mix(in srgb, var(--ps-accent) 42%, transparent)',
                }}
              >
                <svg
                  width="64"
                  height="64"
                  viewBox="0 0 36 36"
                  fill="none"
                  aria-hidden="true"
                >
                  <motion.path
                    d="M17.5 6.5L7.5 23.5L17.5 21V6.5Z"
                    fill="var(--ps-accent)"
                    initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 4, scaleY: 0.72 }}
                    animate={{ opacity: 1, y: 0, scaleY: 1 }}
                    style={{ transformOrigin: '12.5px 22px' }}
                    transition={{ duration: prefersReducedMotion ? 0.2 : 0.55, delay: prefersReducedMotion ? 0 : 0.3, ease: EASE_ARRIVE }}
                  />
                  <motion.path
                    d="M20 11V21L28.5 23.5L20 11Z"
                    fill="var(--ps-warm)"
                    fillOpacity="0.9"
                    initial={prefersReducedMotion ? { opacity: 0.9 } : { opacity: 0, x: -3, scaleY: 0.7 }}
                    animate={{ opacity: 0.9, x: 0, scaleY: 1 }}
                    style={{ transformOrigin: '20px 22px' }}
                    transition={{ duration: prefersReducedMotion ? 0.2 : 0.55, delay: prefersReducedMotion ? 0 : 0.44, ease: EASE_ARRIVE }}
                  />
                  <motion.path
                    d="M6.5 26.2C11.5 24 24.5 24 29.5 26.2L25.5 29.5H10.5L6.5 26.2Z"
                    fill="var(--ps-accent)"
                    initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: prefersReducedMotion ? 0.2 : 0.5, delay: prefersReducedMotion ? 0 : 0.14, ease: EASE_ARRIVE }}
                  />
                </svg>
              </motion.div>
            </div>

            {/* Wordmark & Tagline */}
            <motion.h1
              initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.2 : 0.45, delay: prefersReducedMotion ? 0 : 0.72, ease: EASE_ARRIVE }}
              className="mt-5 font-display text-[32px] font-semibold leading-tight tracking-[-0.02em]"
            >
              页航
            </motion.h1>
            <motion.p
              initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.2 : 0.4, delay: prefersReducedMotion ? 0 : 0.86, ease: EASE_ARRIVE }}
              className="mt-1 font-sans text-[11px] font-medium uppercase tracking-[0.28em]"
              style={{ color: 'var(--ps-ink-muted)' }}
            >
              PageSail
            </motion.p>
            <motion.p
              initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.2 : 0.45, delay: prefersReducedMotion ? 0 : 1.0, ease: EASE_ARRIVE }}
              className="mt-4 max-w-[30ch] font-sans text-[14px] leading-relaxed"
              style={{ color: 'var(--ps-ink-secondary)' }}
            >
              在长文深处，与旧知重逢
            </motion.p>

            {/* Hairline GPU-composited progress indicator */}
            <div
              aria-hidden="true"
              className="mt-8 h-[2px] w-36 overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--ps-border-strong)' }}
            >
              <motion.div
                className="h-full w-full rounded-full"
                style={{
                  backgroundColor: 'var(--ps-accent)',
                  transformOrigin: 'left center',
                }}
                initial={{ scaleX: prefersReducedMotion ? 1 : 0 }}
                animate={{ scaleX: 1 }}
                transition={{
                  duration: prefersReducedMotion ? 0.2 : 1.4,
                  delay: prefersReducedMotion ? 0 : 1.12,
                  ease: [0.22, 1, 0.36, 1],
                }}
              />
            </div>
          </div>
        </motion.dialog>
      )}
    </AnimatePresence>
  );
}
