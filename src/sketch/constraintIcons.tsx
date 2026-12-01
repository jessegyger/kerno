import React from 'react';
import type { ConstraintKind, DimensionKind } from './constraints';

export type ConstraintIconKind = ConstraintKind | DimensionKind | 'construction';

export const ConstraintIcon: React.FC<{
  kind: ConstraintIconKind;
  size?: number;
  rotationDeg?: number;
}> = ({ kind, size = 16, rotationDeg = 0 }) => {
  const style: React.CSSProperties | undefined =
    rotationDeg !== 0 ? { transform: `rotate(${rotationDeg}deg)` } : undefined;

  switch (kind) {
    case 'coincident':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <path d="M2.5 13L8 7.5L13.5 13" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="8" cy="7.5" r="2.4" fill="currentColor" />
        </svg>
      );

    case 'midpoint':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="2" y1="12" x2="14" y2="4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <polygon points="8,4.6 11,9.8 5,9.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      );

    case 'pointOnCurve':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <path d="M2.5 12.5 Q 8 4.5 13.5 11.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="8" cy="8.2" r="2.2" fill="currentColor" />
        </svg>
      );

    case 'horizontal':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="2.5" y1="8" x2="13.5" y2="8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="2.5" y1="5.5" x2="2.5" y2="10.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="13.5" y1="5.5" x2="13.5" y2="10.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      );

    case 'vertical':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="8" y1="2.5" x2="8" y2="13.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="5.5" y1="2.5" x2="10.5" y2="2.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
          <line x1="5.5" y1="13.5" x2="10.5" y2="13.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        </svg>
      );

    case 'parallel':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="3" y1="11.5" x2="10.5" y2="3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <line x1="5.5" y1="13" x2="13" y2="4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );

    case 'perpendicular':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="2.5" y1="13" x2="13.5" y2="13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <line x1="8" y1="13" x2="8" y2="3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <polyline points="8,9.2 11.8,9.2 11.8,13" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );

    case 'tangent':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <circle cx="7" cy="9" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <line x1="2.5" y1="3.5" x2="14" y2="8.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );

    case 'concentric':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      );

    case 'collinear':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="2" y1="13.5" x2="6.8" y2="8.7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="9.2" y1="6.3" x2="14" y2="1.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="6.8" y1="8.7" x2="9.2" y2="6.3" stroke="currentColor" strokeWidth="1.1" strokeDasharray="1.5 1.5" />
        </svg>
      );

    case 'equal':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="3.2" y1="6" x2="12.8" y2="6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <line x1="3.2" y1="10" x2="12.8" y2="10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );

    case 'fix':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <rect x="3.5" y="7.5" width="9" height="6" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M5.5 7.5V5.4a2.5 2.5 0 0 1 5 0v2.1" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      );

    case 'symmetric':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="8" y1="2" x2="8" y2="14" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2 1.8" />
          <polyline points="2.5,5 5.5,8 2.5,11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          <polyline points="13.5,5 10.5,8 13.5,11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'distance':
    case 'horizontalDistance':
    case 'verticalDistance':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="2.5" y1="4" x2="2.5" y2="12" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <line x1="13.5" y1="4" x2="13.5" y2="12" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <line x1="3.2" y1="8" x2="12.8" y2="8" stroke="currentColor" strokeWidth="1.4" />
          <polyline points="5.2,6 3,8 5.2,10" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          <polyline points="10.8,6 13,8 10.8,10" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'angle':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <path d="M3 12.5 L13.5 12.5 M3 12.5 L11.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <path d="M9.5 12.5 A 6.5 6.5 0 0 0 7.6 7.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      );

    case 'radius':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <line x1="8" y1="8" x2="12" y2="4.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="8" cy="8" r="1.1" fill="currentColor" />
        </svg>
      );

    case 'diameter':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <circle cx="8" cy="8" r="5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <line x1="3" y1="13" x2="13" y2="3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      );

    case 'construction':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" style={style}>
          <line x1="3" y1="13" x2="13" y2="3" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.5 2" strokeLinecap="round" />
          <circle cx="3" cy="13" r="1.4" fill="currentColor" />
          <circle cx="13" cy="3" r="1.4" fill="currentColor" />
        </svg>
      );
  }
};
