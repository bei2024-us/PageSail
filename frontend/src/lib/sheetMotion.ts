export function sheetMotion(floating: boolean) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hidden = reduced ? 'translateY(0px)' : floating ? 'translateY(14px)' : 'translateY(calc(100% + 32px))';
  return {
    initial: { transform: hidden, opacity: floating || reduced ? 0 : 1 },
    animate: { transform: 'translateY(0px)', opacity: 1 },
    transition: { duration: reduced ? 0.08 : 0.20, ease: [0.2, 0.72, 0.25, 1] as const },
    exit: {
      transform: hidden, opacity: floating || reduced ? 0 : 1,
      transition: { duration: reduced ? 0.08 : 0.16, ease: [0.45, 0, 0.8, 0.55] as const },
    },
  };
}
