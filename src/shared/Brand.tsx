/** Brand mark: red / navy split square with a white chevron and X. */
export function BrandMark({ className = 'h-9 w-9' }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="bm-top" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#b8432f" />
          <stop offset="1" stopColor="#e5532f" />
        </linearGradient>
      </defs>
      <rect width="100" height="52" rx="0" fill="url(#bm-top)" />
      <rect y="50" width="100" height="50" fill="#1e2a5e" />
      <g fill="#fff">
        <polygon points="12,30 26,30 42,50 26,70 12,70 28,50" />
        <polygon points="38,30 53,30 88,70 73,70" />
        <polygon points="73,30 88,30 53,70 38,70" />
      </g>
    </svg>
  );
}

/** Thin red → navy band, echoing the two halves of the logo. */
export function BrandBand() {
  return <div className="h-[3px] w-full bg-gradient-to-r from-accent via-accent/70 to-brand" />;
}
