import * as THREE from 'three';
import { themeColor } from '../ui/theme';
import { SketchPlacement } from '../sketch/placement';
import { PlaneId, Pt } from '../sketch/store';
import { ArcSeg, Seg, snapSketchUv, type SnapTargetUv, TrackRef, type Uv } from '../sketch/snaps';
import { circlePolygonPoints } from '../sketch/circle';
import { arcPolygonPoints } from '../sketch/arc';

export type SnapTargetWorld =
  | { kind: 'line'; a: Pt; b: Pt }
  | { kind: 'polyline'; points: Pt[] };

export const PLANE_FRAME: Record<
  PlaneId,
  { normal: THREE.Vector3; x: THREE.Vector3; y: THREE.Vector3; up: THREE.Vector3 }
> = {
  xy: {
    normal: new THREE.Vector3(0, 0, 1),
    x: new THREE.Vector3(1, 0, 0),
    y: new THREE.Vector3(0, 1, 0),
    up: new THREE.Vector3(0, 1, 0),
  },
  xz: {
    normal: new THREE.Vector3(0, -1, 0),
    x: new THREE.Vector3(1, 0, 0),
    y: new THREE.Vector3(0, 0, 1),
    up: new THREE.Vector3(0, 0, 1),
  },
  yz: {
    normal: new THREE.Vector3(1, 0, 0),
    x: new THREE.Vector3(0, 1, 0),
    y: new THREE.Vector3(0, 0, 1),
    up: new THREE.Vector3(0, 0, 1),
  },
};

function originPlaneColors(id: PlaneId): { hot: string; cool: string } {
  const token = id === 'xy' ? 'plane-xy' : id === 'xz' ? 'plane-xz' : 'plane-yz';
  const cool = themeColor(token);
  const hot = `#${new THREE.Color(cool).lerp(new THREE.Color('#ffffff'), 0.35).getHexString()}`;
  return { hot, cool };
}

export function createOriginPlanes(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'origin-planes';

  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(0.06, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }),
  );
  sphere.renderOrder = 300;
  sphere.raycast = () => null;
  root.add(sphere);

  const xy = originPlaneColors('xy');
  const xz = originPlaneColors('xz');
  const yz = originPlaneColors('yz');
  addPlane(root, 'xy', [0.5, -0.5, 0], null, xy.hot, xy.cool);
  addPlane(root, 'xz', [0.5, 0, 0.5], [Math.PI / 2, 0, 0], xz.hot, xz.cool);
  addPlane(root, 'yz', [0, -0.5, 0.5], [0, Math.PI / 2, 0], yz.hot, yz.cool);
  return root;
}

function addPlane(
  root: THREE.Group,
  id: PlaneId,
  pos: [number, number, number],
  rot: [number, number, number] | null,
  hot: string,
  cool: string,
) {
  const group = new THREE.Group();
  group.userData = { originPlaneGroup: id };
  group.position.set(...pos);
  if (rot) group.rotation.set(...rot);

  const geo = new THREE.PlaneGeometry(1, 1);
  const mat = new THREE.MeshBasicMaterial({
    color: cool,
    transparent: true,
    opacity: 0.22,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 231;
  mesh.userData = { originPlane: id, hot, cool };
  group.add(mesh);

  const grid = new THREE.GridHelper(1, 4, hot, cool);
  grid.rotation.x = Math.PI / 2;
  grid.raycast = () => null;
  grid.userData = { originPlaneGrid: id };
  group.add(grid);

  const line = new THREE.LineSegments(
    new THREE.EdgesGeometry(geo),
    new THREE.LineBasicMaterial({ color: cool, depthTest: false }),
  );
  line.renderOrder = 232;
  line.raycast = () => null;
  line.userData = { originPlaneBorder: id };
  group.add(line);
  root.add(group);
}

export function applyOriginPlanesTheme(root: THREE.Group): void {
  for (const child of root.children) {
    const id = child.userData?.originPlaneGroup as PlaneId | undefined;
    if (!id) continue;
    const { hot, cool } = originPlaneColors(id);
    let oldGrid: THREE.GridHelper | null = null;
    for (const part of child.children) {
      if (part instanceof THREE.Mesh && part.userData?.originPlane === id) {
        part.userData.hot = hot;
        part.userData.cool = cool;
        (part.material as THREE.MeshBasicMaterial).color.set(cool);
      } else if (part instanceof THREE.LineSegments && part.userData?.originPlaneBorder === id) {
        (part.material as THREE.LineBasicMaterial).color.set(cool);
      } else if (part instanceof THREE.GridHelper && part.userData?.originPlaneGrid === id) {
        oldGrid = part;
      }
    }
    if (oldGrid) {
      child.remove(oldGrid);
      oldGrid.geometry.dispose();
      const mat = oldGrid.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
      const grid = new THREE.GridHelper(1, 4, hot, cool);
      grid.rotation.x = Math.PI / 2;
      grid.raycast = () => null;
      grid.userData = { originPlaneGrid: id };
      child.add(grid);
    }
  }
}

export function hoverOriginPlane(root: THREE.Group, id: PlaneId | null) {
  root.traverse((obj) => {
    const data = obj.userData as { originPlane?: PlaneId; hot?: string; cool?: string };
    if (!data.originPlane || !(obj instanceof THREE.Mesh)) return;
    const mat = obj.material as THREE.MeshBasicMaterial;
    const on = data.originPlane === id;
    mat.color.set(on ? data.hot! : data.cool!);
    mat.opacity = on ? 0.65 : 0.22;
  });
}

export function isOrthographicCamera(camera: THREE.Camera): camera is THREE.OrthographicCamera {
  return (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
}

export function worldUnitsPerPixel(camera: THREE.Camera, viewHeight: number, distance: number) {
  const h = Math.max(viewHeight, 1);
  if (isOrthographicCamera(camera)) {
    return (camera.top - camera.bottom) / (camera.zoom * h);
  }
  const persp = camera as THREE.PerspectiveCamera;
  const fov = ((persp.fov ?? 45) * Math.PI) / 180;
  return (2 * Math.tan(fov / 2) * Math.max(distance, 1e-6)) / (Math.max(persp.zoom ?? 1, 1e-6) * h);
}

/**
 * Orthographic pick rays start this far behind the camera plane, so a ray finds geometry and
 * planes on both sides of the camera. The camera's own near plane is fitted to the content
 * (depthFit.ts) and can lie in front of a sketch or drag plane, so it is not used as the origin.
 */
const ORTHO_RAY_BACKOFF = 10000;

export function setRaycasterFromCamera(
  raycaster: THREE.Raycaster,
  ndc: THREE.Vector2,
  camera: THREE.Camera,
): void {
  raycaster.setFromCamera(ndc, camera);
  if (isOrthographicCamera(camera)) {
    // setFromCamera puts an orthographic origin on the camera plane.
    raycaster.ray.origin.addScaledVector(raycaster.ray.direction, -Math.max(ORTHO_RAY_BACKOFF, -camera.near));
  }
}

export function frameVectors(plane: PlaneId, placement?: SketchPlacement | null) {
  if (placement) {
    return {
      origin: new THREE.Vector3(...placement.origin),
      x: new THREE.Vector3(...placement.x),
      y: new THREE.Vector3(...placement.y),
      normal: new THREE.Vector3(...placement.normal),
      up: new THREE.Vector3(...placement.y),
    };
  }
  const frame = PLANE_FRAME[plane];
  return {
    origin: new THREE.Vector3(),
    x: frame.x,
    y: frame.y,
    normal: frame.normal,
    up: frame.up,
  };
}

export function rayPointOnPlane(
  raycaster: THREE.Raycaster,
  plane: PlaneId,
  placement?: SketchPlacement | null,
): THREE.Vector3 | null {
  const frame = frameVectors(plane, placement);
  const mathPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(frame.normal, frame.origin);
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(mathPlane, hit)) return null;
  return hit;
}

export function toPlaneUv(point: THREE.Vector3, plane: PlaneId, placement?: SketchPlacement | null): [number, number] {
  const frame = frameVectors(plane, placement);
  const delta = point.clone().sub(frame.origin);
  return [delta.dot(frame.x), delta.dot(frame.y)];
}

export function fromPlaneUv(uv: [number, number], plane: PlaneId, placement?: SketchPlacement | null): THREE.Vector3 {
  const frame = frameVectors(plane, placement);
  return frame.origin.clone().addScaledVector(frame.x, uv[0]).addScaledVector(frame.y, uv[1]);
}

export type SketchArc = {
  center: Pt;
  a: Pt;
  b: Pt;
  mid: Pt;
  radius: number;
  closed?: boolean;
  host?: boolean;
};

export function snapSketchPoint(
  hit: THREE.Vector3,
  plane: PlaneId,
  camera: THREE.Camera,
  viewHeight: number,
  endpoints: Pt[],
  from: Pt | null,
  midpoints: Pt[] = [],
  segments: { a: Pt; b: Pt; host?: boolean; collinearOnly?: boolean; noGuide?: boolean; alwaysGuide?: boolean; poly?: Pt[] }[] = [],
  tracked: TrackRef[] = [],
  placement?: SketchPlacement | null,
  arcs: SketchArc[] = [],
  snapAxes = true,
  allowOrtho = true,
  /** Armed guide segments, already in plane coordinates. */
  guidedSegments: Seg[] = [],
  /** Locked stroke direction (unit, plane UV). Crossings are found along it. */
  lockedDir: [number, number] | null = null,
  /** Line tool: lock 90° off a line the stroke already starts on. */
  lockConnectedPerp = false,
  /** Line tool: top, bottom, left, and right of every closed circle. */
  centerQuadrants = false,
  /** Center-Circle radius drag: foot-on-line/arc snaps produce tangent, not perpendicular. */
  circleRadiusSnap = false,
): {
  point: THREE.Vector3;
  kind: ReturnType<typeof snapSketchUv>['kind'];
  uv: [number, number];
  wpp: number;
  raw: [number, number];
  /** Circle center to draw while the snap is an arc endpoint or midpoint. */
  showCenter: THREE.Vector3 | null;
  targets: SnapTargetWorld[];
  inferredAngle?: { kind: 'parallel' | 'perpendicular'; target: SnapTargetWorld };
} {
  const raw = toPlaneUv(hit, plane, placement);
  const endUv = endpoints.map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
  const midUv = midpoints.map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
  const fromUv = from ? toPlaneUv(new THREE.Vector3(...from), plane, placement) : null;
  const polyUvCache = new Map<Pt[], Uv[]>();
  const segUv: Seg[] = segments.map((seg) => {
    let polyUv: Uv[] | undefined;
    if (seg.poly && seg.poly.length >= 2) {
      polyUv = polyUvCache.get(seg.poly);
      if (!polyUv) {
        polyUv = seg.poly.map((p) => toPlaneUv(new THREE.Vector3(...p), plane, placement));
        polyUvCache.set(seg.poly, polyUv);
      }
    }
    return {
      a: toPlaneUv(new THREE.Vector3(...seg.a), plane, placement),
      b: toPlaneUv(new THREE.Vector3(...seg.b), plane, placement),
      host: seg.host,
      collinearOnly: seg.collinearOnly,
      noGuide: seg.noGuide,
      alwaysGuide: seg.alwaysGuide,
      ...(polyUv ? { poly: polyUv } : {}),
    };
  });
  const arcUv: ArcSeg[] = arcs.map((arc) => ({
    center: toPlaneUv(new THREE.Vector3(...arc.center), plane, placement),
    a: toPlaneUv(new THREE.Vector3(...arc.a), plane, placement),
    b: toPlaneUv(new THREE.Vector3(...arc.b), plane, placement),
    mid: toPlaneUv(new THREE.Vector3(...arc.mid), plane, placement),
    radius: arc.radius,
    closed: arc.closed,
    host: arc.host,
  }));
  const dist = Math.max(camera.position.distanceTo(hit), 0.05);
  const wpp = worldUnitsPerPixel(camera, viewHeight, dist);
  const snapped = snapSketchUv(
    raw,
    endUv,
    wpp,
    fromUv,
    midUv,
    segUv,
    tracked,
    arcUv,
    snapAxes,
    allowOrtho,
    guidedSegments,
    lockedDir,
    lockConnectedPerp,
    centerQuadrants,
    circleRadiusSnap,
  );
  const toWorld = (uv: Uv): Pt => {
    const v = fromPlaneUv(uv, plane, placement);
    return [v.x, v.y, v.z];
  };
  const targets: SnapTargetWorld[] = [];
  if (snapped.targets) {
    for (const target of snapped.targets as SnapTargetUv[]) {
      if (target.kind === 'line') {
        targets.push({ kind: 'line', a: toWorld(target.a), b: toWorld(target.b) });
      } else if (target.kind === 'polyline') {
        if (target.points.length >= 2) {
          targets.push({ kind: 'polyline', points: target.points.map(toWorld) });
        }
      } else if (target.kind === 'arc') {
        if (target.closed) {
          const poly = circlePolygonPoints(target.center, target.radius, 64);
          if (poly.length >= 3) {
            const worldPts = poly.map(toWorld);
            worldPts.push(worldPts[0]);
            targets.push({ kind: 'polyline', points: worldPts });
          }
        } else {
          const poly = arcPolygonPoints(target.a, target.b, target.mid, 48);
          if (poly.length >= 2) {
            targets.push({ kind: 'polyline', points: poly.map(toWorld) });
          }
        }
      }
    }
  }
  let inferredAngle: { kind: 'parallel' | 'perpendicular'; target: SnapTargetWorld } | undefined;
  if (snapped.inferredAngle && snapped.inferredAngle.target.kind === 'line') {
    inferredAngle = {
      kind: snapped.inferredAngle.kind,
      target: {
        kind: 'line',
        a: toWorld(snapped.inferredAngle.target.a),
        b: toWorld(snapped.inferredAngle.target.b),
      },
    };
  }
  return {
    point: fromPlaneUv(snapped.uv, plane, placement),
    kind: snapped.kind,
    uv: snapped.uv,
    wpp,
    raw,
    showCenter: snapped.showCenter ? fromPlaneUv(snapped.showCenter, plane, placement) : null,
    targets,
    ...(inferredAngle ? { inferredAngle } : {}),
  };
}

export function snapToGrid(point: THREE.Vector3, plane: PlaneId, step: number): THREE.Vector3 {
  const frame = PLANE_FRAME[plane];
  const u = point.dot(frame.x);
  const v = point.dot(frame.y);
  const su = Math.round(u / step) * step;
  const sv = Math.round(v / step) * step;
  return new THREE.Vector3()
    .addScaledVector(frame.x, su)
    .addScaledVector(frame.y, sv);
}
