import { cn } from '../lib/utils';

export function BrandMark({ className, size = 28 }: { className?: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      className={cn('shrink-0', className)}
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="10" fill="var(--ps-accent-soft)" />
      <path d="M17.5 6.5L7.5 23.5L17.5 21V6.5Z" fill="var(--ps-accent)" />
      <path d="M20 11V21L28.5 23.5L20 11Z" fill="var(--ps-warm)" fillOpacity="0.88" />
      <path d="M6.5 26.2C11.5 24 24.5 24 29.5 26.2L25.5 29.5H10.5L6.5 26.2Z" fill="var(--ps-accent)" />
    </svg>
  );
}
