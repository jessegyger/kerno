/** Shared marks: sketch grid is the universal sketch family badge. */

export function SketchMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <line x1="6.2" y1="2.5" x2="6.2" y2="13.5" stroke="currentColor" strokeWidth="1.2" />
      <line x1="9.8" y1="2.5" x2="9.8" y2="13.5" stroke="currentColor" strokeWidth="1.2" />
      <line x1="2.5" y1="6.2" x2="13.5" y2="6.2" stroke="currentColor" strokeWidth="1.2" />
      <line x1="2.5" y1="9.8" x2="13.5" y2="9.8" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

export function SolidMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 10.5 8 13.2 13 10.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M3 6.2 8 8.9 13 6.2 8 3.5Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M3 6.2v4.3M13 6.2v4.3M8 8.9v4.3" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

/** Prebaked 3D shapes mark: a shaded sphere with an equator arc. */
export function PrimitivesMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="5.6"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <ellipse
        cx="8"
        cy="8"
        rx="5.6"
        ry="2.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeOpacity="0.85"
      />
      <ellipse
        cx="8"
        cy="8"
        rx="2.3"
        ry="5.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.0"
        strokeOpacity="0.55"
      />
    </svg>
  );
}

export function ConstraintsMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <line x1="2.5" y1="12.5" x2="13.5" y2="12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <line x1="8" y1="12.5" x2="8" y2="3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <polyline points="8,9 11.5,9 11.5,12.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="8" cy="3.5" r="1.4" fill="currentColor" />
    </svg>
  );
}

export function ConstructionMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.5 11.4 8 14l5.5-2.6-5.5-2.6Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeOpacity="0.55"
        strokeLinejoin="round"
      />
      <path
        d="M2.5 6.2 8 8.8l5.5-2.6L8 3.6Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Tools menu mark: open-end wrench (not a layers stack). */
export function ToolsMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M9.4 2.6a3.1 3.1 0 0 0-3.5 4.1L2.7 9.9a1.55 1.55 0 0 0 0 2.2l1.2 1.2a1.55 1.55 0 0 0 2.2 0l3.2-3.2a3.1 3.1 0 0 0 4.1-3.5L11.4 8.6 7.4 4.6Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx="11.05" cy="4.95" r="1.05" fill="currentColor" fillOpacity="0.9" />
      <path
        d="M3.55 12.45 2.85 13.15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Fusion-style Variables / Parameters mark: italic "fx".
 * Color via `currentColor` so callers can tint it blue.
 */
export function FxMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      {/* f stem + curved top + crossbar */}
      <path
        d="M5.1 13.2V6.15c0-1.55.72-2.55 2.2-2.55.42 0 .86.08 1.18.22"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3.55 8.35h3.85"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
      {/* x */}
      <path
        d="M9.15 6.55 13.05 13.05M13.15 6.55 9.05 13.05"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Origin picker triad icon mirroring the 3D XY / XZ / YZ origin planes and center dot. */
export function OriginPickerMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      {/* YZ plane (top-left vertical) */}
      <polygon
        points="8,8 2.8,5.1 2.8,10.7 8,13.6"
        fill="var(--gcad-plane-yz, #4fd1a5)"
        fillOpacity="0.32"
        stroke="var(--gcad-plane-yz, #4fd1a5)"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* XZ plane (top-right vertical) */}
      <polygon
        points="8,8 13.2,5.1 13.2,10.7 8,13.6"
        fill="var(--gcad-plane-xz, #f59e0b)"
        fillOpacity="0.32"
        stroke="var(--gcad-plane-xz, #f59e0b)"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* XY plane (top diamond) */}
      <polygon
        points="8,2.2 13.2,5.1 8,8 2.8,5.1"
        fill="var(--gcad-plane-xy, #60a5fa)"
        fillOpacity="0.36"
        stroke="var(--gcad-plane-xy, #60a5fa)"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* Center origin point */}
      <circle cx="8" cy="8" r="1.5" fill="#ffffff" />
    </svg>
  );
}
