import { geometryOfBody, registerSketchTool } from '../sketch/registry';
import './move';
import { moveGesture } from './moveGesture';
import { useMoveStore } from './moveSession';

function MoveIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M 6 3.5 L 10.5 2 L 13.5 4.2 L 13.5 9.2 L 9 10.7 L 6 8.5 Z M 6 3.5 L 9 5.7 L 13.5 4.2 M 9 5.7 L 9 10.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M 2 12.5 L 6.2 12.5 M 4.7 11 L 6.2 12.5 L 4.7 14 M 2 12.5 L 2 8.8 M 0.8 10 L 2 8.8 L 3.2 10"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

registerSketchTool({
  id: 'move',
  label: 'Move',
  shortcut: 'M',
  section: 'Solid',
  family: 'solid',
  icon: <MoveIcon />,
  start: () => useMoveStore.getState().open(),
  featureType: 'solid.move',
  edit: (feature) => useMoveStore.getState().edit(feature),
  highlight: (feature, solids) => {
    if (feature.params.target === 'faces' && Array.isArray(feature.params.faces)) {
      const faces = Array.from(
        new Set(
          (feature.params.faces as { faceName?: unknown }[])
            .map((f) => (typeof f?.faceName === 'string' ? f.faceName : ''))
            .filter(Boolean),
        ),
      );
      return { faces, edges: [] };
    }
    if (feature.params.copy === true) {
      const copyBodies = Array.isArray(feature.params.copyBodies)
        ? (feature.params.copyBodies as unknown[]).filter((b): b is string => typeof b === 'string' && b.length > 0)
        : feature.outputs?.bodies && feature.outputs.bodies.length > 0
          ? feature.outputs.bodies
          : typeof feature.params.copyBody === 'string' && feature.params.copyBody
            ? [feature.params.copyBody]
            : [];
      const faces: string[] = [];
      const edges: string[] = [];
      for (const id of copyBodies) {
        const hit = geometryOfBody(id, solids);
        faces.push(...hit.faces);
        edges.push(...hit.edges);
      }
      return { faces, edges };
    }
    const rawBodies = Array.isArray(feature.params.bodies)
      ? (feature.params.bodies as unknown[]).filter((b): b is string => typeof b === 'string' && b.length > 0)
      : [];
    const targetIds =
      rawBodies.length > 0
        ? rawBodies
        : typeof feature.params.body === 'string' && feature.params.body
          ? [feature.params.body]
          : [];
    const faces: string[] = [];
    const edges: string[] = [];
    for (const id of targetIds) {
      const hit = geometryOfBody(id, solids);
      faces.push(...hit.faces);
      edges.push(...hit.edges);
    }
    return { faces, edges };
  },
  gesture: moveGesture,
  enterOrder: 190,
  dismissOrder: 130,
  enter: () => {
    const store = useMoveStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  dismiss: () => {
    const store = useMoveStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
