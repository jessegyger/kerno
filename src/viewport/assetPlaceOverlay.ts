import * as THREE from 'three';
import { assetBoxGeometry, localToUv } from '../sketch/assetPlaceGesture';
import { useAssetPlaceStore } from '../sketch/assetPlaceSession';
import { fromPlaneUv } from './planes';

const textureCache = new Map<string, THREE.Texture>();

function getTexture(dataUrl: string, onLoad: () => void): THREE.Texture {
  const hit = textureCache.get(dataUrl);
  if (hit) return hit;
  const loader = new THREE.TextureLoader();
  const tex = loader.load(dataUrl, onLoad);
  tex.colorSpace = THREE.SRGBColorSpace;
  textureCache.set(dataUrl, tex);
  return tex;
}

function disposeGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children.pop()!;
    if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.LineSegments) {
      child.geometry.dispose();
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        // Keep shared dataUrl textures in textureCache
        if ('map' in m && m.map) {
          m.map = null;
        }
        m.dispose();
      }
    }
  }
}

export function syncAssetPlaceOverlay(
  group: THREE.Group,
  camera: THREE.Camera,
  viewHeight: number,
  onTextureReady?: () => void,
): void {
  disposeGroup(group);
  const s = useAssetPlaceStore.getState();
  if (!s.active || s.step !== 'adjust') return;

  const toWorld = (uv: [number, number], lift = 0.04) => {
    const pt = fromPlaneUv(uv, s.plane, s.placement);
    if (Math.abs(lift) < 1e-6) return pt;
    const o = fromPlaneUv([0, 0], s.plane, s.placement);
    const u = fromPlaneUv([1, 0], s.plane, s.placement).sub(o).normalize();
    const v = fromPlaneUv([0, 1], s.plane, s.placement).sub(o).normalize();
    const n = new THREE.Vector3().crossVectors(u, v).normalize();
    return pt.addScaledVector(n, lift);
  };

  // 1. Live Asset Content (SVG vectors or Image textured quad)
  if (s.kind === 'svg') {
    const polylines = s.transformedPolylines();
    const pts: THREE.Vector3[] = [];
    for (const poly of polylines) {
      const n = poly.points.length;
      const segs = poly.closed ? n : n - 1;
      for (let i = 0; i < segs; i += 1) {
        pts.push(toWorld(poly.points[i]!, 0.05), toWorld(poly.points[(i + 1) % n]!, 0.05));
      }
    }
    if (pts.length >= 2) {
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const lineMat = new THREE.LineBasicMaterial({ color: 0x7dd3fc, depthTest: false });
      const lines = new THREE.LineSegments(lineGeo, lineMat);
      lines.renderOrder = 65;
      group.add(lines);
    }
  } else if (s.kind === 'image' && s.imageDataUrl) {
    const tex = getTexture(s.imageDataUrl, () => onTextureReady?.());
    tex.repeat.set(s.flipX ? -1 : 1, s.flipY ? -1 : 1);
    tex.offset.set(s.flipX ? 1 : 0, s.flipY ? 1 : 0);
    const hw = s.widthMm * 0.5;
    const hh = s.heightMm * 0.5;
    const bl = toWorld(localToUv(s.center, s.angleDeg, -hw, -hh), 0.01);
    const br = toWorld(localToUv(s.center, s.angleDeg, hw, -hh), 0.01);
    const tr = toWorld(localToUv(s.center, s.angleDeg, hw, hh), 0.01);
    const tl = toWorld(localToUv(s.center, s.angleDeg, -hw, hh), 0.01);
    const quadGeo = new THREE.BufferGeometry();
    quadGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        [bl.x, bl.y, bl.z, br.x, br.y, br.z, tr.x, tr.y, tr.z, tl.x, tl.y, tl.z],
        3,
      ),
    );
    quadGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    quadGeo.setIndex([0, 1, 2, 0, 2, 3]);
    quadGeo.computeVertexNormals();
    const quadMat = new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      opacity: s.opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(quadGeo, quadMat);
    mesh.renderOrder = 40;
    group.add(mesh);
  }

  // 2. Transform Box Outline & Handles
  const centerWorld = toWorld(s.center, 0.06);
  const dist = Math.max(camera.position.distanceTo(centerWorld), 0.1);
  const wpp =
    camera instanceof THREE.PerspectiveCamera
      ? (2 * dist * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(viewHeight, 1)
      : camera instanceof THREE.OrthographicCamera
        ? (camera.top - camera.bottom) / (camera.zoom * Math.max(viewHeight, 1))
        : 0.1;

  const geom = assetBoxGeometry(s.center, s.widthMm, s.heightMm, s.angleDeg, wpp);

  const boxLoop = [...geom.corners, geom.corners[0]].map((uv) => toWorld(uv, 0.07));
  const boxGeo = new THREE.BufferGeometry().setFromPoints(boxLoop);
  const boxLine = new THREE.Line(
    boxGeo,
    new THREE.LineBasicMaterial({ color: 0xf3dca2, transparent: true, opacity: 0.9, depthTest: false }),
  );
  boxLine.renderOrder = 66;
  group.add(boxLine);

  // Rotate stem
  const stemGeo = new THREE.BufferGeometry().setFromPoints(geom.rotateStem.map((uv) => toWorld(uv, 0.07)));
  const stemLine = new THREE.Line(
    stemGeo,
    new THREE.LineBasicMaterial({ color: 0x4da3ff, depthTest: false }),
  );
  stemLine.renderOrder = 66;
  group.add(stemLine);

  // X/Y move arrows
  for (const arrow of geom.moveArrows) {
    const aGeo = new THREE.BufferGeometry().setFromPoints([toWorld(arrow.from, 0.08), toWorld(arrow.to, 0.08)]);
    const aLine = new THREE.Line(
      aGeo,
      new THREE.LineBasicMaterial({ color: arrow.axis === 0 ? 0xf87171 : 0x4ade80, depthTest: false }),
    );
    aLine.renderOrder = 67;
    group.add(aLine);
  }

  // Handles: corners (amber squares), edge midpoints (cream bars), rotate (blue circle)
  const cornerSize = Math.max(wpp * 5.2, 0.35);
  const edgeSize = Math.max(wpp * 4.2, 0.28);
  const rotRadius = Math.max(wpp * 5.6, 0.4);

  for (const item of geom.handles) {
    const pos = toWorld(item.uv, 0.08);
    if (item.handle.kind === 'corner') {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(cornerSize, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0xf3dca2, depthTest: false }),
      );
      m.position.copy(pos);
      m.renderOrder = 68;
      group.add(m);
    } else if (item.handle.kind === 'edge') {
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(edgeSize * 1.4, edgeSize * 1.4, edgeSize * 1.4),
        new THREE.MeshBasicMaterial({ color: 0xebe6df, depthTest: false }),
      );
      m.position.copy(pos);
      m.renderOrder = 68;
      group.add(m);
    } else if (item.handle.kind === 'rotate') {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(rotRadius, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0x4da3ff, depthTest: false }),
      );
      m.position.copy(pos);
      m.renderOrder = 68;
      group.add(m);
    } else if (item.handle.kind === 'axis') {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(edgeSize * 1.1, 10, 10),
        new THREE.MeshBasicMaterial({ color: item.handle.axis === 0 ? 0xf87171 : 0x4ade80, depthTest: false }),
      );
      m.position.copy(pos);
      m.renderOrder = 68;
      group.add(m);
    }
  }
}
