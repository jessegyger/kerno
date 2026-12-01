import * as THREE from 'three';
import type { DocumentModel } from '../core/document/types';
import { localToUv } from '../sketch/assetPlaceGesture';
import { useAssetPlaceStore } from '../sketch/assetPlaceSession';
import { readSketch } from '../sketch/model';
import { featureReached, sketchSuppressedAtPlayhead } from '../sketch/visibility';
import { fromPlaneUv } from './planes';

const canvasTexCache = new Map<string, THREE.Texture>();

function getCanvasTexture(dataUrl: string, onLoad: () => void): THREE.Texture {
  const hit = canvasTexCache.get(dataUrl);
  if (hit) return hit;
  const loader = new THREE.TextureLoader();
  const tex = loader.load(dataUrl, onLoad);
  tex.colorSpace = THREE.SRGBColorSpace;
  canvasTexCache.set(dataUrl, tex);
  return tex;
}

function disposeGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children.pop()!;
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if ('map' in m && m.map) m.map = null;
        m.dispose();
      }
    }
  }
}

/** Render persisted SketchImageCanvas reference underlays onto visible sketch planes. */
export function syncSketchCanvasesOverlay(
  group: THREE.Group,
  doc: DocumentModel,
  onTextureReady?: () => void,
): void {
  disposeGroup(group);
  const placeState = useAssetPlaceStore.getState();
  const hiddenCanvasId =
    placeState.active && placeState.step === 'adjust' ? placeState.editingCanvasId : null;
  const hiddenSketchId = hiddenCanvasId ? placeState.sketchId : null;

  for (let i = 0; i < doc.features.length; i += 1) {
    const feature = doc.features[i];
    if (!feature || feature.type !== 'sketch') continue;
    if (!featureReached(doc, i) || sketchSuppressedAtPlayhead(doc, i)) continue;
    const sk = readSketch(feature);
    if (!sk?.canvases || sk.canvases.length === 0) continue;

    const o = fromPlaneUv([0, 0], sk.plane, sk.placement);
    const u = fromPlaneUv([1, 0], sk.plane, sk.placement).sub(o).normalize();
    const v = fromPlaneUv([0, 1], sk.plane, sk.placement).sub(o).normalize();
    const n = new THREE.Vector3().crossVectors(u, v).normalize();

    for (const canvas of sk.canvases) {
      if (hiddenCanvasId && feature.id === hiddenSketchId && canvas.id === hiddenCanvasId) continue;
      const tex = getCanvasTexture(canvas.dataUrl, () => onTextureReady?.());
      tex.repeat.set(canvas.flipX ? -1 : 1, canvas.flipY ? -1 : 1);
      tex.offset.set(canvas.flipX ? 1 : 0, canvas.flipY ? 1 : 0);
      const hw = canvas.widthMm * 0.5;
      const hh = canvas.heightMm * 0.5;
      const toW = (lx: number, ly: number) =>
        fromPlaneUv(localToUv(canvas.center, canvas.angleDeg, lx, ly), sk.plane, sk.placement).addScaledVector(n, 0.005);

      const bl = toW(-hw, -hh);
      const br = toW(hw, -hh);
      const tr = toW(hw, hh);
      const tl = toW(-hw, hh);

      const geo = new THREE.BufferGeometry();
      geo.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(
          [bl.x, bl.y, bl.z, br.x, br.y, br.z, tr.x, tr.y, tr.z, tl.x, tl.y, tl.z],
          3,
        ),
      );
      geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      geo.computeVertexNormals();

      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: canvas.opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 25;
      group.add(mesh);
    }
  }
}
