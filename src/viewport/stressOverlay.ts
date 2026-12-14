import * as THREE from 'three';
import type { TessellatedSolid } from '../kernel/client';
import type { PickedStressFace } from '../analysis/stressSession';
import type { StressSolveResult } from '../analysis/stressSolver';

/**
 * Engineering stress colormap:
 *   0.00 -> Deep Blue (#1d4ed8)
 *   0.25 -> Cyan      (#06b6d4)
 *   0.50 -> Green     (#22c55e)
 *   0.75 -> Amber     (#f59e0b)
 *   1.00 -> Red       (#ef4444)
 *   >1.0 -> Hot Magenta-Red (#ff1a5e) break / delamination zone
 */
export function stressFailureColor(fi: number, out: [number, number, number]): void {
  const stops: readonly [number, number, number, number][] = [
    [0.0, 0.11, 0.31, 0.85],
    [0.25, 0.02, 0.71, 0.83],
    [0.5, 0.13, 0.77, 0.37],
    [0.75, 0.96, 0.62, 0.04],
    [1.0, 0.94, 0.27, 0.27],
    [1.35, 1.0, 0.08, 0.38],
  ];
  const x = Math.max(0, Math.min(1.35, fi));
  for (let i = 0; i + 1 < stops.length; i += 1) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (x <= b[0]) {
      const t = (x - a[0]) / Math.max(b[0] - a[0], 1e-6);
      out[0] = a[1] + (b[1] - a[1]) * t;
      out[1] = a[2] + (b[2] - a[2]) * t;
      out[2] = a[3] + (b[3] - a[3]) * t;
      return;
    }
  }
  const last = stops[stops.length - 1]!;
  out[0] = last[1];
  out[1] = last[2];
  out[2] = last[3];
}

function buildPickedFaceGeometry(solid: TessellatedSolid, faces: PickedStressFace[]): THREE.BufferGeometry | null {
  const posList: number[] = [];
  const idxList: number[] = [];
  let vOff = 0;
  for (const picked of faces) {
    const f = solid.faces.find((cand) => {
      const tf = cand as { pickToken?: string; faceName?: string };
      return picked.pickToken && tf.pickToken
        ? tf.pickToken === picked.pickToken
        : tf.faceName === picked.faceName;
    });
    if (!f) continue;
    for (let i = 0; i < f.positions.length; i += 1) posList.push(f.positions[i]!);
    for (let i = 0; i < f.indices.length; i += 1) idxList.push(f.indices[i]! + vOff);
    vOff += f.positions.length / 3;
  }
  if (posList.length === 0 || idxList.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(posList, 3));
  geo.setIndex(idxList);
  geo.computeVertexNormals();
  return geo;
}

/**
 * 3D viewport overlay for 3D-Print Stress & Snap-Fit FEA:
 * - Fixed-face blue highlights & Snap/Push-face amber highlights + direction arrows
 * - Subtle 3D print bed & layer-stacking arrow for FDM anisotropy orientation
 * - Smooth vertex-colored deformed stress heatmap mesh with live 60fps flex animation
 */
export class StressViewportOverlay {
  readonly group = new THREE.Group();

  private selectionGroup = new THREE.Group();
  private arrowGroup = new THREE.Group();
  private bedGroup = new THREE.Group();

  private fixedMat: THREE.MeshBasicMaterial;
  private loadMat: THREE.MeshBasicMaterial;
  private hoverMat: THREE.MeshBasicMaterial;

  private resultMesh: THREE.Mesh | null = null;
  private resultGeo: THREE.BufferGeometry | null = null;
  private resultMat: THREE.MeshStandardMaterial;
  private restPositions: Float32Array | null = null;
  private displacements: Float32Array | null = null;

  constructor() {
    this.group.name = 'stressAnalysisOverlay';
    this.group.renderOrder = 24;

    this.fixedMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.loadMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.hoverMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.resultMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.45,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });

    this.group.add(this.selectionGroup, this.arrowGroup, this.bedGroup);
  }

  updateSelection(opts: {
    solid: TessellatedSolid | null;
    fixedFaces: PickedStressFace[];
    loadFaces: PickedStressFace[];
    hoveredFace: PickedStressFace | null;
    loadDir: [number, number, number];
    showBuildPlate: boolean;
    buildUp: [number, number, number];
    hideFaceTints: boolean;
  }): void {
    this.clearGroup(this.selectionGroup);
    this.clearGroup(this.arrowGroup);
    this.clearGroup(this.bedGroup);

    const { solid, fixedFaces, loadFaces, hoveredFace, loadDir, showBuildPlate, buildUp, hideFaceTints } = opts;
    if (!solid) return;

    // Compute solid bounding box for arrow & print bed sizing
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    const up = new THREE.Vector3(buildUp[0], buildUp[1], buildUp[2]).normalize();
    let minProj = Infinity;
    for (const face of solid.faces) {
      const p = face.positions;
      for (let i = 0; i < p.length; i += 3) {
        const x = p[i]!;
        const y = p[i + 1]!;
        const z = p[i + 2]!;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
        const proj = x * up.x + y * up.y + z * up.z;
        if (proj < minProj) minProj = proj;
      }
    }
    if (!Number.isFinite(minX)) return;
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const diag = Math.max(10, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));

    if (!hideFaceTints) {
      if (fixedFaces.length > 0) {
        const geo = buildPickedFaceGeometry(solid, fixedFaces);
        if (geo) {
          const mesh = new THREE.Mesh(geo, this.fixedMat);
          mesh.renderOrder = 25;
          this.selectionGroup.add(mesh);
        }
      }
      if (loadFaces.length > 0) {
        const geo = buildPickedFaceGeometry(solid, loadFaces);
        if (geo) {
          const mesh = new THREE.Mesh(geo, this.loadMat);
          mesh.renderOrder = 26;
          this.selectionGroup.add(mesh);
        }
      }
      if (hoveredFace && hoveredFace.bodyId === solid.bodyId) {
        const geo = buildPickedFaceGeometry(solid, [hoveredFace]);
        if (geo) {
          const mesh = new THREE.Mesh(geo, this.hoverMat);
          mesh.renderOrder = 27;
          this.selectionGroup.add(mesh);
        }
      }
    }

    // Load / snap push direction arrows on each picked load face
    const dir = new THREE.Vector3(loadDir[0], loadDir[1], loadDir[2]).normalize();
    const arrowLen = Math.max(8, Math.min(28, diag * 0.28));
    for (const lf of loadFaces) {
      const tip = new THREE.Vector3(lf.centroid[0], lf.centroid[1], lf.centroid[2]);
      const start = tip.clone().addScaledVector(dir, -arrowLen);
      const arrow = new THREE.ArrowHelper(dir, start, arrowLen, 0xf59e0b, arrowLen * 0.3, arrowLen * 0.18);
      arrow.renderOrder = 29;
      this.arrowGroup.add(arrow);
    }

    // Subtle 3D print bed & layer-stacking arrow when an FDM material is selected
    if (showBuildPlate) {
      const centerProj = cx * up.x + cy * up.y + cz * up.z;
      const bedCenter = new THREE.Vector3(cx, cy, cz).addScaledVector(up, minProj - 0.6 - centerProj);
      const bedSize = Math.max(24, diag * 1.15);
      const bedPlaneGeo = new THREE.PlaneGeometry(bedSize, bedSize);
      const bedPlaneMat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.06,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const bedMesh = new THREE.Mesh(bedPlaneGeo, bedPlaneMat);
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), up);
      bedMesh.position.copy(bedCenter);
      bedMesh.quaternion.copy(quat);
      this.bedGroup.add(bedMesh);

      const grid = new THREE.GridHelper(bedSize, 10, 0x38bdf8, 0x38bdf8);
      (grid.material as THREE.Material).transparent = true;
      (grid.material as THREE.Material).opacity = 0.18;
      // GridHelper lies in XZ (normal +Y); rotate +Y -> up
      grid.position.copy(bedCenter);
      grid.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
      this.bedGroup.add(grid);

      // Layer-stacking upward arrow beside the part
      const ref = Math.abs(up.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      const side = new THREE.Vector3().crossVectors(up, ref).normalize();
      const layerArrowOrigin = bedCenter.clone().addScaledVector(side, bedSize * 0.48);
      const layerArrowLen = Math.max(10, Math.min(30, diag * 0.32));
      const layerArrow = new THREE.ArrowHelper(
        up,
        layerArrowOrigin,
        layerArrowLen,
        0x38bdf8,
        layerArrowLen * 0.28,
        layerArrowLen * 0.16,
      );
      this.bedGroup.add(layerArrow);
    }
  }

  setResult(positions: Float32Array | null, indices: Uint32Array | null, result: StressSolveResult | null): void {
    this.disposeResultMesh();
    if (!positions || !indices || !result) return;

    this.restPositions = new Float32Array(positions);
    this.displacements = new Float32Array(result.vertexDisplacements);

    const numVerts = Math.floor(positions.length / 3);
    const colors = new Float32Array(numVerts * 3);
    const rgb: [number, number, number] = [0, 0, 0];
    for (let v = 0; v < numVerts; v += 1) {
      stressFailureColor(result.vertexFailureIndex[v] ?? 0, rgb);
      colors[v * 3] = rgb[0];
      colors[v * 3 + 1] = rgb[1];
      colors[v * 3 + 2] = rgb[2];
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
    geo.computeVertexNormals();

    const mesh = new THREE.Mesh(geo, this.resultMat);
    mesh.renderOrder = 22;
    this.resultGeo = geo;
    this.resultMesh = mesh;
    this.group.add(mesh);
  }

  /** Updates deformed heatmap mesh vertices smoothly for live flex animation (phase01 in [0, 1]). */
  updateFlexFrame(phase01: number, deformScale: number): void {
    if (!this.resultGeo || !this.restPositions || !this.displacements) return;
    const posAttr = this.resultGeo.getAttribute('position') as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const scale = phase01 * deformScale;
    const rest = this.restPositions;
    const disp = this.displacements;
    for (let i = 0; i < arr.length; i += 1) {
      arr[i] = rest[i]! + disp[i]! * scale;
    }
    posAttr.needsUpdate = true;
    this.resultGeo.computeVertexNormals();
  }

  private clearGroup(grp: THREE.Group): void {
    while (grp.children.length > 0) {
      const child = grp.children[0]!;
      grp.remove(child);
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material;
        if (mat && mat !== this.fixedMat && mat !== this.loadMat && mat !== this.hoverMat && mat !== this.resultMat) {
          if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
          else mat.dispose();
        }
      });
    }
  }

  private disposeResultMesh(): void {
    if (this.resultMesh) {
      this.group.remove(this.resultMesh);
      this.resultMesh = null;
    }
    if (this.resultGeo) {
      this.resultGeo.dispose();
      this.resultGeo = null;
    }
    this.restPositions = null;
    this.displacements = null;
  }

  clear(): void {
    this.clearGroup(this.selectionGroup);
    this.clearGroup(this.arrowGroup);
    this.clearGroup(this.bedGroup);
    this.disposeResultMesh();
  }

  dispose(): void {
    this.clear();
    this.fixedMat.dispose();
    this.loadMat.dispose();
    this.hoverMat.dispose();
    this.resultMat.dispose();
  }
}
