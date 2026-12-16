import { registerSketchTool } from '../sketch/registry';
import { constructionPlaneEdgeGesture } from './constructionPlaneEdgeGesture';
import {
  alongPathPlaneGesture,
  anglePlaneGesture,
  midplanePlaneGesture,
  offsetPlaneGesture,
  tangentPlaneGesture,
  threePointsPlaneGesture,
  twoEdgesPlaneGesture,
} from './constructionPlaneGesture';
import { useConstructionPlaneStore } from './constructionPlaneSession';
import './planes';

export function OffsetPlaneIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Base reference plane */}
      <path
        d="M2.5 11.4 7.5 14l6-3.1-5-2.6Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeOpacity="0.5"
        strokeLinejoin="round"
      />
      {/* Offset plane above */}
      <path
        d="M2.5 5.4 7.5 8l6-3.1-5-2.6Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      {/* Offset arrow */}
      <path
        d="M8 10.6V6.2M6.7 7.4 8 6l1.3 1.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PlaneAtAngleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Hinge axis */}
      <line
        x1="2.2"
        y1="11.6"
        x2="13.8"
        y2="8.8"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      {/* Tilted plane hinged on the axis */}
      <path
        d="M2.8 11.4 4.8 3.6 13.4 2.1 11.6 9.3Z"
        fill="currentColor"
        fillOpacity="0.2"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      {/* Angle arc */}
      <path
        d="M9.7 13.2a4.1 4.1 0 0 0 2.5-3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function MidplaneIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Bottom reference plane */}
      <path
        d="M2.5 11.8 7.5 14.3l6-3-5-2.5Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeOpacity="0.48"
        strokeLinejoin="round"
      />
      {/* Top reference plane */}
      <path
        d="M2.5 4.2 7.5 6.7l6-3-5-2.5Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeOpacity="0.48"
        strokeLinejoin="round"
      />
      {/* Middle plane */}
      <path
        d="M2.5 8 7.5 10.5l6-3-5-2.5Z"
        fill="currentColor"
        fillOpacity="0.28"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'offsetPlane',
  label: 'Offset Plane',
  section: 'Construction',
  family: 'solid',
  featureType: 'construction.offsetPlane',
  icon: <OffsetPlaneIcon />,
  start: () => useConstructionPlaneStore.getState().openOffset(),
  edit: (feature) => useConstructionPlaneStore.getState().edit(feature),
  gesture: offsetPlaneGesture,
  enterOrder: 210,
  dismissOrder: 150,
  enter: () => {
    const store = useConstructionPlaneStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useConstructionPlaneStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});

registerSketchTool({
  id: 'planeAtAngle',
  label: 'Plane at Angle',
  section: 'Construction',
  family: 'solid',
  featureType: 'construction.anglePlane',
  icon: <PlaneAtAngleIcon />,
  start: () => useConstructionPlaneStore.getState().openAngle(),
  edit: (feature) => useConstructionPlaneStore.getState().edit(feature),
  gesture: anglePlaneGesture,
});

registerSketchTool({
  id: 'constructionPlane.edge',
  label: 'Construction Plane Edge',
  section: 'Construction',
  hidden: true,
  icon: null,
  start: () => {},
  gesture: constructionPlaneEdgeGesture,
});

export function PlaneAlongPathIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Curved path */}
      <path
        d="M2.2 13.4 C4.5 9.8 6.5 6.8 13.8 3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      {/* Plane perpendicular to path */}
      <path
        d="M5.2 4.4 11.4 6.6 10.2 11.6 4.0 9.4Z"
        fill="currentColor"
        fillOpacity="0.24"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'midplane',
  label: 'Midplane',
  section: 'Construction',
  family: 'solid',
  featureType: 'construction.midplane',
  icon: <MidplaneIcon />,
  start: () => useConstructionPlaneStore.getState().openMidplane(),
  edit: (feature) => useConstructionPlaneStore.getState().edit(feature),
  gesture: midplanePlaneGesture,
});

registerSketchTool({
  id: 'planeAlongPath',
  label: 'Plane Along Path',
  section: 'Construction',
  family: 'solid',
  featureType: 'construction.planeAlongPath',
  icon: <PlaneAlongPathIcon />,
  start: () => useConstructionPlaneStore.getState().openAlongPath(),
  edit: (feature) => useConstructionPlaneStore.getState().edit(feature),
  gesture: alongPathPlaneGesture,
});

export function PlaneTwoEdgesIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Plane spanned by two edges */}
      <path
        d="M2.5 11.2 5.2 3.8 13.5 5.2 10.8 12.6Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* Two highlighted edges */}
      <line x1="2.5" y1="11.2" x2="5.2" y2="3.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <line x1="10.8" y1="12.6" x2="13.5" y2="5.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function PlaneThreePointsIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Plane passing through 3 points */}
      <path
        d="M2.5 11.2 6.8 3.2 13.5 6.4 9.2 13.4Z"
        fill="currentColor"
        fillOpacity="0.2"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      {/* Three vertex dots */}
      <circle cx="6.8" cy="3.4" r="1.5" fill="currentColor" />
      <circle cx="2.7" cy="11.1" r="1.5" fill="currentColor" />
      <circle cx="13.1" cy="6.6" r="1.5" fill="currentColor" />
    </svg>
  );
}

export function PlaneTangentIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      {/* Cylinder cross-section */}
      <circle
        cx="6.4"
        cy="9.4"
        r="4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeOpacity="0.65"
      />
      {/* Tangent plane touching cylinder */}
      <path
        d="M6.2 2.4 13.8 4.4 12.2 12.6 4.6 10.6Z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      {/* Tangency point */}
      <circle cx="9.2" cy="6.6" r="1.3" fill="currentColor" />
    </svg>
  );
}

registerSketchTool({
  id: 'planeTwoEdges',
  label: 'Plane Through Two Edges',
  section: 'Construction',
  family: 'solid',
  featureType: 'construction.planeTwoEdges',
  icon: <PlaneTwoEdgesIcon />,
  start: () => useConstructionPlaneStore.getState().openTwoEdges(),
  edit: (feature) => useConstructionPlaneStore.getState().edit(feature),
  gesture: twoEdgesPlaneGesture,
});

registerSketchTool({
  id: 'planeThreePoints',
  label: 'Plane Through Three Points',
  section: 'Construction',
  family: 'solid',
  featureType: 'construction.planeThreePoints',
  icon: <PlaneThreePointsIcon />,
  start: () => useConstructionPlaneStore.getState().openThreePoints(),
  edit: (feature) => useConstructionPlaneStore.getState().edit(feature),
  gesture: threePointsPlaneGesture,
});

registerSketchTool({
  id: 'planeTangent',
  label: 'Tangent Plane',
  section: 'Construction',
  family: 'solid',
  featureType: 'construction.planeTangent',
  icon: <PlaneTangentIcon />,
  start: () => useConstructionPlaneStore.getState().openTangent(),
  edit: (feature) => useConstructionPlaneStore.getState().edit(feature),
  gesture: tangentPlaneGesture,
});
