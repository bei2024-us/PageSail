export function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d="M15.2 4L6 21.5L15.2 19.2V4Z" fill="var(--ps-accent)" />
      <path d="M17.4 8.5V19.6L26 22L17.4 8.5Z" fill="var(--ps-warm)" fillOpacity="0.88" />
      <path
        d="M4 24.4C10.5 22.2 21.5 22.2 28 24.4L24.2 27.6H7.8L4 24.4Z"
        fill="var(--ps-accent)"
      />
    </svg>
  );
}
