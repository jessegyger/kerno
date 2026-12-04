/** Windows-style maximize: one large square. */
export function MaximizeGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true">
      <rect
        x="1.75"
        y="1.75"
        width="8.5"
        height="8.5"
        rx="0.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  );
}

/** Windows-style restore down: the raised window behind the current one. */
export function RestoreGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M4 3.25V2.25h5.75V8h-1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <rect
        x="2"
        y="4"
        width="6"
        height="6"
        rx="0.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
      />
    </svg>
  );
}
