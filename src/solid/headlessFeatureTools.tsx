/**
 * Tool/icon metadata registrations for solid features created from context actions
 * or imports (`solid.removeBody`, `solid.removeFaces`, `solid.import`) so the Timeline
 * renders their distinct icons cleanly without special-case branches.
 */
import { geometryOwnedBy, registerSketchTool } from '../sketch/registry';

function DeleteBodyIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.5 5.3 7.2 2.8 11.9 5.3 V10.3 L7.2 12.8 L2.5 10.3 Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M2.5 5.3 7.2 7.8 11.9 5.3 M7.2 7.8 V12.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      {/* Red X remove badge */}
      <circle cx="11.8" cy="11.4" r="3.1" fill="#ef4444" stroke="currentColor" strokeWidth="0.9" />
      <path
        d="M10.5 10.1 13.1 12.7 M13.1 10.1 10.5 12.7"
        fill="none"
        stroke="#ffffff"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function DeleteFacesIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.5 5.3 7.2 2.8 11.9 5.3 V10.5 L7.2 13.0 L2.5 10.5 Z"
        fill="currentColor"
        fillOpacity="0.14"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M2.5 5.3 7.2 7.8 11.9 5.3 M7.2 7.8 V13.0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      {/* Highlighted deleted pocket/hole circle on top face */}
      <ellipse
        cx="7.2"
        cy="5.3"
        rx="2.1"
        ry="1.15"
        fill="#ef4444"
        fillOpacity="0.72"
        stroke="currentColor"
        strokeWidth="0.95"
      />
      <path
        d="M10.6 10.2 13.4 13.0 M13.4 10.2 10.6 13.0"
        fill="none"
        stroke="#ef4444"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ImportSolidIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.2 7.2 8 4.7 12.8 7.2 V11.7 L8 14.2 L3.2 11.7 Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M3.2 7.2 8 9.7 12.8 7.2 M8 9.7 V14.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* Downward import arrow */}
      <path
        d="M8 1.4 V6.4 M6.1 4.6 8 6.6 9.9 4.6"
        fill="none"
        stroke="#60a5fa"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'removeBody',
  label: 'Delete Body',
  section: 'Solid',
  family: 'solid',
  featureType: 'solid.removeBody',
  icon: <DeleteBodyIcon />,
  hidden: true,
  start: () => undefined,
});

registerSketchTool({
  id: 'removeFaces',
  label: 'Delete Face / Hole',
  section: 'Solid',
  family: 'solid',
  featureType: 'solid.removeFaces',
  icon: <DeleteFacesIcon />,
  hidden: true,
  start: () => undefined,
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
});

registerSketchTool({
  id: 'importSolid',
  label: 'Import CAD Solid',
  section: 'Solid',
  family: 'solid',
  featureType: 'solid.import',
  icon: <ImportSolidIcon />,
  hidden: true,
  start: () => undefined,
  highlight: (feature, solids) => geometryOwnedBy(feature.id, solids),
});
