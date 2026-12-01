/**
 * Closed-shell ghost for the body being edited.
 * The shaded surface stays, with the far side fainter than the near side.
 * Depth is not written, so the cavity shows through. Other bodies stay solid.
 */
import * as THREE from 'three';

/** Near-side opacity of the selected body. Far fragments scale down from this. */
export const SHELL_GHOST_NEAR_OPACITY = 0.62;

/** Far-side alpha as a fraction of the near side, before the back-face dim. */
export const SHELL_GHOST_FAR_SCALE = 0.32;

export interface ShellGhostUniform {
  value: number;
}

export function closedShellGhostBody(input: {
  active: boolean;
  target: string;
  openingCount: number;
  selectedBodyId: string | null;
  bodyId: string;
}): boolean {
  return (
    input.active &&
    input.target === 'body' &&
    input.openingCount === 0 &&
    input.selectedBodyId != null &&
    input.selectedBodyId === input.bodyId
  );
}

/** 1 on the near side of the body, SHELL_GHOST_FAR_SCALE on the far side. */
export function shellViewAlphaScale(viewZ: number, nearZ: number, farZ: number): number {
  const span = Math.max(farZ - nearZ, 1e-4);
  const t = Math.min(1, Math.max(0, (farZ - viewZ) / span));
  return SHELL_GHOST_FAR_SCALE + (1 - SHELL_GHOST_FAR_SCALE) * t;
}

export function bindShellGhost(
  shader: { uniforms: Record<string, { value: unknown }>; fragmentShader: string },
  uniforms: { fade: ShellGhostUniform; near: ShellGhostUniform; far: ShellGhostUniform },
): void {
  if (!shader.fragmentShader.includes('#include <opaque_fragment>')) return;
  shader.uniforms.uShellFade = uniforms.fade;
  shader.uniforms.uShellNear = uniforms.near;
  shader.uniforms.uShellFar = uniforms.far;
  if (!shader.fragmentShader.includes('uniform float uShellFade;')) {
    shader.fragmentShader =
      'uniform float uShellFade;\nuniform float uShellNear;\nuniform float uShellFar;\n' + shader.fragmentShader;
  }
  shader.fragmentShader = shader.fragmentShader.replace(
    '#include <opaque_fragment>',
    `if (uShellFade > 0.5) {
      float shellSpan = max(uShellFar - uShellNear, 1e-4);
      float shellT = clamp((uShellFar - vViewPosition.z) / shellSpan, 0.0, 1.0);
      float shellDepth = mix(${SHELL_GHOST_FAR_SCALE.toFixed(2)}, 1.0, shellT);
      float shellFacing = gl_FrontFacing ? 1.0 : 0.62;
      diffuseColor.a *= shellDepth * shellFacing;
    }
    #include <opaque_fragment>`,
  );
}

const worldBox = new THREE.Box3();
const meshBox = new THREE.Box3();
const corner = new THREE.Vector3();
const viewPoint = new THREE.Vector3();
let ghostWasOn = false;

function viewDepth(camera: THREE.Camera, point: THREE.Vector3): number {
  viewPoint.copy(point).applyMatrix4(camera.matrixWorldInverse);
  return -viewPoint.z;
}

function viewRange(camera: THREE.Camera, meshes: THREE.Mesh[]): { near: number; far: number } | null {
  worldBox.makeEmpty();
  let any = false;
  for (const mesh of meshes) {
    const geometry = mesh.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingBox) continue;
    meshBox.copy(geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
    worldBox.union(meshBox);
    any = true;
  }
  if (!any || worldBox.isEmpty()) return null;
  let near = Infinity;
  let far = -Infinity;
  const { min, max } = worldBox;
  for (const x of [min.x, max.x]) {
    for (const y of [min.y, max.y]) {
      for (const z of [min.z, max.z]) {
        const depth = viewDepth(camera, corner.set(x, y, z));
        near = Math.min(near, depth);
        far = Math.max(far, depth);
      }
    }
  }
  if (!(far > near)) far = near + 1;
  return { near, far };
}

function fadeUniform(material: THREE.Material): ShellGhostUniform | null {
  const uniform = (material.userData as { shellFade?: ShellGhostUniform }).shellFade;
  return uniform ?? null;
}

function restoreEdge(material: THREE.Material) {
  const data = material.userData as { shellBaseOpacity?: number; shellBaseTransparent?: boolean };
  if (data.shellBaseOpacity == null) return;
  material.opacity = data.shellBaseOpacity;
  if (data.shellBaseTransparent != null) material.transparent = data.shellBaseTransparent;
  delete data.shellBaseOpacity;
  delete data.shellBaseTransparent;
}

function fadeEdge(material: THREE.Material, scale: number) {
  const data = material.userData as { shellBaseOpacity?: number; shellBaseTransparent?: boolean };
  if (data.shellBaseOpacity == null) {
    data.shellBaseOpacity = material.opacity;
    data.shellBaseTransparent = material.transparent;
  }
  material.transparent = true;
  material.opacity = Math.max(0.12, data.shellBaseOpacity * scale);
}

/**
 * Fade the selected body's shaded faces and its edges with view depth.
 * Leaves every other body opaque. Safe to call every frame; a no-op once the ghost is off.
 */
export function updateShellGhostDepth(
  camera: THREE.Camera,
  solids: THREE.Object3D,
  edges: THREE.Object3D,
  ghostBodyId: string | null,
): void {
  if (!ghostBodyId) {
    if (!ghostWasOn) return;
    ghostWasOn = false;
    solids.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const material = mesh.material as THREE.Material | undefined;
      const fade = material && fadeUniform(material);
      if (fade) fade.value = 0;
      if (material) restoreEdge(material);
      for (const child of obj.children) {
        const wire = (child as THREE.Mesh).material as THREE.Material | undefined;
        if (wire) restoreEdge(wire);
      }
    });
    edges.traverse((obj) => {
      const material = (obj as THREE.Mesh).material as THREE.Material | undefined;
      if (material) restoreEdge(material);
    });
    return;
  }
  ghostWasOn = true;
  const ghostMeshes: THREE.Mesh[] = [];
  solids.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if ((mesh.userData as { bodyId?: string }).bodyId === ghostBodyId) ghostMeshes.push(mesh);
  });
  const range = viewRange(camera, ghostMeshes);
  for (const mesh of ghostMeshes) {
    const material = mesh.material as THREE.MeshStandardMaterial;
    const data = material.userData as {
      shellFade?: ShellGhostUniform;
      shellNear?: ShellGhostUniform;
      shellFar?: ShellGhostUniform;
    };
    if (data.shellFade) data.shellFade.value = 1;
    if (range && data.shellNear && data.shellFar) {
      data.shellNear.value = range.near;
      data.shellFar.value = range.far;
    }
  }
  solids.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const material = mesh.material as THREE.Material | undefined;
    const fade = material && fadeUniform(material);
    if (fade && (mesh.userData as { bodyId?: string }).bodyId !== ghostBodyId) fade.value = 0;
  });
  const fadeObject = (obj: THREE.Object3D, material: THREE.Material | undefined) => {
    if (!material) return;
    const bodyId = (obj.userData as { bodyId?: string }).bodyId;
    if (bodyId !== ghostBodyId || !range) {
      restoreEdge(material);
      return;
    }
    const points = (obj.userData as { points?: ArrayLike<number> }).points;
    let depth = (range.near + range.far) / 2;
    if (points && points.length >= 3) {
      const index = Math.floor(points.length / 6) * 3;
      corner.set(points[index], points[index + 1], points[index + 2]);
      obj.localToWorld(corner);
      depth = viewDepth(camera, corner);
    }
    fadeEdge(material, shellViewAlphaScale(depth, range.near, range.far));
  };
  edges.traverse((obj) => {
    fadeObject(obj, (obj as THREE.Mesh).material as THREE.Material | undefined);
  });
  for (const mesh of ghostMeshes) {
    for (const child of mesh.children) {
      if (!(child instanceof THREE.LineSegments)) continue;
      child.userData.bodyId = ghostBodyId;
      fadeObject(child, child.material as THREE.Material);
    }
  }
}
