import * as THREE from 'three';
import type { ContactHotspot, PhysicsMotorConfig, PhysicsSolidInput } from '../physics/physicsEngine';
import { buildMergedBodyGeometry } from '../physics/physicsEngine';
import type { HoveredPhysicsFace } from '../physics/physicsSession';

const MAX_SHADER_HOTSPOTS = 24;
const MAX_CLIP_PLANES = 4;

const STRESS_VERTEX_SHADER = /* glsl */ `
varying vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const STRESS_FRAGMENT_SHADER = /* glsl */ `
uniform vec4 uHotspots[${MAX_SHADER_HOTSPOTS}];
uniform int uHotspotCount;
uniform float uRadiusMm;
uniform vec4 uClipPlanes[${MAX_CLIP_PLANES}];
uniform int uClipCount;
varying vec3 vWorldPos;

void main() {
  for (int i = 0; i < ${MAX_CLIP_PLANES}; i++) {
    if (i >= uClipCount) break;
    if (dot(vWorldPos, uClipPlanes[i].xyz) + uClipPlanes[i].w < 0.0) discard;
  }

  float glow = 0.0;
  float peakStress = 0.0;
  float sigma = uRadiusMm * 0.42;
  float invTwoSigmaSq = 1.0 / max(2.0 * sigma * sigma, 0.0001);

  for (int i = 0; i < ${MAX_SHADER_HOTSPOTS}; i++) {
    if (i >= uHotspotCount) break;
    vec4 h = uHotspots[i];
    vec3 diff = vWorldPos - h.xyz;
    float d2 = dot(diff, diff);
    if (d2 > uRadiusMm * uRadiusMm) continue;
    float f = h.w * exp(-d2 * invTwoSigmaSq);
    if (f > glow) {
      glow = f;
      peakStress = max(peakStress, h.w);
    }
  }

  if (glow < 0.025) discard;

  float s = clamp(peakStress, 0.0, 1.0);
  vec3 col = vec3(1.0, mix(0.42, 0.04, s), 0.02);
  float alpha = clamp(glow * 0.95, 0.0, 0.92);
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

interface BodySurfaceOverlay {
  bodyId: string;
  comMm: [number, number, number];
  radiusMm: number;
  geometry: THREE.BufferGeometry;
  stressMaterial: THREE.ShaderMaterial;
  stressUniforms: {
    uHotspots: { value: THREE.Vector4[] };
    uHotspotCount: { value: number };
    uRadiusMm: { value: number };
    uClipPlanes: { value: THREE.Vector4[] };
    uClipCount: { value: number };
  };
  stressMesh: THREE.Mesh;
  pinMesh: THREE.Mesh;
}

/**
 * Renders 3D visual overlays for Simulate mode right inside the main viewport:
 * - Per-pixel glowing stress/friction patches directly ON the actual body surfaces (x-ray visible)
 * - Subtle base highlight on pinned bodies so you can see what is anchored
 * - 3D spring grab tether when dragging/spinning a body
 * - Floor plane & gravity direction arrow
 */
export class PhysicsViewportOverlay {
  readonly group = new THREE.Group();

  private surfaceGroup = new THREE.Group();
  private motorGroup = new THREE.Group();
  private floorHoverMesh: THREE.Mesh | null = null;
  private floorHoverGeo: THREE.BufferGeometry | null = null;
  private floorHoverMat: THREE.MeshBasicMaterial;
  private floorHoverKey: string | null = null;
  private bodyOverlays = new Map<string, BodySurfaceOverlay>();
  private motorRingGeo: THREE.BufferGeometry;
  private motorRingMat: THREE.LineBasicMaterial;
  private motorArrowMat: THREE.MeshBasicMaterial;
  private motorArrowGeo: THREE.ConeGeometry;

  private pinMaterial: THREE.MeshBasicMaterial;
  private hoverPinMaterial: THREE.MeshBasicMaterial;
  private weldMaterial: THREE.MeshBasicMaterial;
  private clipPlanes: THREE.Plane[] = [];

  private grabLine: THREE.Line;
  private grabLineGeo: THREE.BufferGeometry;
  private grabLineMat: THREE.LineBasicMaterial;
  private grabAnchorDot: THREE.Mesh;
  private grabTargetDot: THREE.Mesh;

  private floorGroup = new THREE.Group();
  private floorDisc: THREE.Mesh;
  private floorRing: THREE.LineLoop;
  private gravityArrow: THREE.ArrowHelper;

  constructor() {
    this.group.name = 'physicsOverlay';
    this.group.renderOrder = 25;

    this.surfaceGroup.name = 'physicsSurfaceOverlays';
    this.group.add(this.surfaceGroup);

    this.motorGroup.name = 'physicsMotorOverlays';
    this.motorGroup.renderOrder = 29;
    this.group.add(this.motorGroup);

    const motorArcPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 36; i += 1) {
      const a = (i / 36) * Math.PI * 1.65;
      motorArcPts.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0));
    }
    this.motorRingGeo = new THREE.BufferGeometry().setFromPoints(motorArcPts);
    this.motorRingMat = new THREE.LineBasicMaterial({
      color: 0x22c55e,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    this.motorArrowGeo = new THREE.ConeGeometry(0.18, 0.42, 10);
    this.motorArrowMat = new THREE.MeshBasicMaterial({
      color: 0x22c55e,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });

    this.pinMaterial = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.hoverPinMaterial = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.weldMaterial = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });

    this.floorHoverMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.44,
      side: THREE.DoubleSide,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    // Grab spring tether
    this.grabLineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    this.grabLineMat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    this.grabLine = new THREE.Line(this.grabLineGeo, this.grabLineMat);
    this.grabLine.visible = false;
    this.grabLine.renderOrder = 30;
    this.group.add(this.grabLine);

    const dotGeo = new THREE.SphereGeometry(1, 14, 10);
    const anchorMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const targetMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      depthTest: false,
      transparent: true,
      opacity: 0.9,
    });
    this.grabAnchorDot = new THREE.Mesh(dotGeo, anchorMat);
    this.grabAnchorDot.visible = false;
    this.grabAnchorDot.renderOrder = 31;
    this.grabTargetDot = new THREE.Mesh(dotGeo, targetMat);
    this.grabTargetDot.visible = false;
    this.grabTargetDot.renderOrder = 31;
    this.group.add(this.grabAnchorDot, this.grabTargetDot);

    // Subtle floor disc + gravity arrow
    const discGeo = new THREE.CircleGeometry(1, 48);
    const discMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.06,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.floorDisc = new THREE.Mesh(discGeo, discMat);
    this.floorGroup.add(this.floorDisc);

    const ringPts: THREE.Vector3[] = [];
    for (let i = 0; i < 48; i += 1) {
      const a = (i / 48) * Math.PI * 2;
      ringPts.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0));
    }
    const ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
    const ringMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
    });
    this.floorRing = new THREE.LineLoop(ringGeo, ringMat);
    this.floorGroup.add(this.floorRing);

    this.gravityArrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, -1),
      new THREE.Vector3(0, 0, 0),
      15,
      0x38bdf8,
      4,
      2.5,
    );
    this.floorGroup.visible = false;
    this.group.add(this.floorGroup);
    this.group.add(this.gravityArrow);
    this.gravityArrow.visible = false;
  }

  /** Apply Section Analysis clipping planes to body highlights, face hovers, and stress glow (leaving floor & motor arrows visible). */
  setClippingPlanes(planes: readonly THREE.Plane[]): void {
    this.clipPlanes = planes.length > 0 ? [...planes] : [];
    const clippedMats = [this.pinMaterial, this.hoverPinMaterial, this.weldMaterial, this.floorHoverMat];
    for (const m of clippedMats) {
      const hadLen = m.clippingPlanes?.length ?? 0;
      if (this.clipPlanes.length === 0) {
        if (hadLen > 0 || m.clippingPlanes !== null) {
          m.clippingPlanes = null;
          if (hadLen > 0) m.needsUpdate = true;
        }
      } else {
        m.clippingPlanes = this.clipPlanes;
        if (hadLen !== this.clipPlanes.length) m.needsUpdate = true;
      }
    }
    const count = Math.min(this.clipPlanes.length, MAX_CLIP_PLANES);
    for (const rec of this.bodyOverlays.values()) {
      const vecs = rec.stressUniforms.uClipPlanes.value;
      for (let i = 0; i < count; i += 1) {
        const p = this.clipPlanes[i]!;
        vecs[i]!.set(p.normal.x, p.normal.y, p.normal.z, p.constant);
      }
      rec.stressUniforms.uClipCount.value = count;
    }
  }

  /** Build per-body surface meshes for per-pixel stress glow and pinned-base tinting. */
  setSolids(solids: PhysicsSolidInput[]): void {
    this.disposeSurfaces();
    for (const solid of solids) {
      const merged = buildMergedBodyGeometry(solid);
      if (!merged) continue;

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(merged.verticesMm, 3));
      geo.setIndex(new THREE.BufferAttribute(merged.indices, 1));

      const hotspotVecs: THREE.Vector4[] = [];
      for (let i = 0; i < MAX_SHADER_HOTSPOTS; i += 1) {
        hotspotVecs.push(new THREE.Vector4(0, 0, 0, 0));
      }
      const clipVecs: THREE.Vector4[] = [];
      const clipCount = Math.min(this.clipPlanes.length, MAX_CLIP_PLANES);
      for (let i = 0; i < MAX_CLIP_PLANES; i += 1) {
        if (i < clipCount) {
          const p = this.clipPlanes[i]!;
          clipVecs.push(new THREE.Vector4(p.normal.x, p.normal.y, p.normal.z, p.constant));
        } else {
          clipVecs.push(new THREE.Vector4(0, 0, 0, 0));
        }
      }
      const stressUniforms = {
        uHotspots: { value: hotspotVecs },
        uHotspotCount: { value: 0 },
        uRadiusMm: { value: 3.0 },
        uClipPlanes: { value: clipVecs },
        uClipCount: { value: clipCount },
      };
      const stressMaterial = new THREE.ShaderMaterial({
        vertexShader: STRESS_VERTEX_SHADER,
        fragmentShader: STRESS_FRAGMENT_SHADER,
        uniforms: stressUniforms,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });

      const stressMesh = new THREE.Mesh(geo, stressMaterial);
      stressMesh.visible = false;
      stressMesh.renderOrder = 28;
      stressMesh.frustumCulled = false;

      const pinMesh = new THREE.Mesh(geo, this.pinMaterial);
      pinMesh.visible = false;
      pinMesh.renderOrder = 26;
      pinMesh.frustumCulled = false;

      const [sx, sy, sz] = merged.bboxSizeMm;
      const bodyRadiusMm = Math.max(6, Math.hypot(sx, sy, sz) * 0.35);

      this.surfaceGroup.add(pinMesh, stressMesh);
      this.bodyOverlays.set(solid.bodyId, {
        bodyId: solid.bodyId,
        comMm: [...merged.comMm],
        radiusMm: bodyRadiusMm,
        geometry: geo,
        stressMaterial,
        stressUniforms,
        stressMesh,
        pinMesh,
      });
    }
  }

  updatePinnedHighlights(
    pinnedBodyIds: string[],
    hoveredBodyId: string | null,
    showPinTints: boolean,
    matrices?: Map<string, THREE.Matrix4>,
    weldDraftIds: string[] = [],
    showWeldTints = false,
    showMotorHover = false,
  ): void {
    const pinnedSet = new Set(pinnedBodyIds);
    const weldSet = new Set(weldDraftIds);
    // Brighter blue tint while selecting/editing bases so selection is unmistakable; subtle while running
    this.pinMaterial.opacity = showPinTints ? 0.28 : 0.09;
    for (const [bodyId, rec] of this.bodyOverlays) {
      const mat = matrices?.get(bodyId);
      if (mat) {
        rec.pinMesh.matrixAutoUpdate = false;
        rec.pinMesh.matrix.copy(mat);
        rec.pinMesh.matrixWorldNeedsUpdate = true;
      } else if (!rec.pinMesh.matrixAutoUpdate) {
        rec.pinMesh.matrixAutoUpdate = true;
        rec.pinMesh.position.set(0, 0, 0);
        rec.pinMesh.rotation.set(0, 0, 0);
        rec.pinMesh.scale.set(1, 1, 1);
        rec.pinMesh.updateMatrix();
        rec.pinMesh.matrixWorldNeedsUpdate = true;
      }

      const isWeld = showWeldTints && weldSet.has(bodyId);
      const isWeldHover = showWeldTints && hoveredBodyId === bodyId;
      const isMotorHover = showMotorHover && hoveredBodyId === bodyId;
      const isPinned = pinnedSet.has(bodyId);
      const isPinHover = showPinTints && hoveredBodyId === bodyId;

      if (isWeld || isWeldHover || isMotorHover) {
        rec.pinMesh.visible = true;
        rec.pinMesh.material = this.weldMaterial;
      } else if (isPinned || isPinHover) {
        rec.pinMesh.visible = true;
        rec.pinMesh.material = isPinHover && !isPinned ? this.hoverPinMaterial : this.pinMaterial;
      } else {
        rec.pinMesh.visible = false;
      }
    }
  }

  /** Highlights the exact hovered planar face during Pick Bottom Face mode. */
  updateHoveredFloorFace(
    hoveredFace: HoveredPhysicsFace | null,
    solids: PhysicsSolidInput[],
    matrices?: Map<string, THREE.Matrix4>,
  ): void {
    if (!hoveredFace) {
      if (this.floorHoverMesh) this.floorHoverMesh.visible = false;
      this.floorHoverKey = null;
      return;
    }

    const key = `${hoveredFace.bodyId}::${hoveredFace.pickToken ?? hoveredFace.faceName}`;
    if (key !== this.floorHoverKey || !this.floorHoverMesh) {
      this.disposeFloorHover();
      const solid = solids.find((s) => s.bodyId === hoveredFace.bodyId);
      const face = solid?.faces.find((f) => {
        const tf = f as { pickToken?: string; faceName?: string };
        return hoveredFace.pickToken && tf.pickToken
          ? tf.pickToken === hoveredFace.pickToken
          : tf.faceName === hoveredFace.faceName;
      });
      if (!face || face.positions.length === 0 || face.indices.length === 0) {
        this.floorHoverKey = null;
        return;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(face.positions), 3));
      geo.setIndex(new THREE.BufferAttribute(new Uint32Array(face.indices), 1));
      const mesh = new THREE.Mesh(geo, this.floorHoverMat);
      mesh.renderOrder = 27;
      mesh.frustumCulled = false;
      this.floorHoverGeo = geo;
      this.floorHoverMesh = mesh;
      this.floorHoverKey = key;
      this.group.add(mesh);
    }

    const mesh = this.floorHoverMesh;
    if (!mesh) return;
    const mat = matrices?.get(hoveredFace.bodyId);
    if (mat) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(mat);
      mesh.matrixWorldNeedsUpdate = true;
    } else if (!mesh.matrixAutoUpdate) {
      mesh.matrixAutoUpdate = true;
      mesh.position.set(0, 0, 0);
      mesh.rotation.set(0, 0, 0);
      mesh.scale.set(1, 1, 1);
      mesh.updateMatrix();
      mesh.matrixWorldNeedsUpdate = true;
    }
    mesh.visible = true;
  }

  private disposeFloorHover(): void {
    if (this.floorHoverMesh) {
      this.group.remove(this.floorHoverMesh);
      this.floorHoverMesh = null;
    }
    if (this.floorHoverGeo) {
      this.floorHoverGeo.dispose();
      this.floorHoverGeo = null;
    }
    this.floorHoverKey = null;
  }

  /**
   * Renders localized per-pixel glowing stress patches directly ON the actual body surfaces
   * around each active body-to-body contact point, visible right through outer walls.
   */
  updateSurfaceStress(
    hotspots: ContactHotspot[],
    matrices: Map<string, THREE.Matrix4>,
    enabled: boolean,
    sceneScaleMm: number,
  ): void {
    if (!enabled || hotspots.length === 0) {
      for (const rec of this.bodyOverlays.values()) {
        rec.stressMesh.visible = false;
        rec.stressUniforms.uHotspotCount.value = 0;
      }
      return;
    }

    const byBody = new Map<string, ContactHotspot[]>();
    for (const h of hotspots) {
      const listA = byBody.get(h.bodyA);
      if (listA) listA.push(h);
      else byBody.set(h.bodyA, [h]);
      if (h.bodyB) {
        const listB = byBody.get(h.bodyB);
        if (listB) listB.push(h);
        else byBody.set(h.bodyB, [h]);
      }
    }

    // Localized glow radius so driving gear teeth, tight bores, and pinch zones stand out clearly
    const radiusMm = Math.max(2.6, Math.min(6.8, sceneScaleMm * 0.075));

    for (const [bodyId, rec] of this.bodyOverlays) {
      const list = byBody.get(bodyId);
      if (!list || list.length === 0) {
        rec.stressMesh.visible = false;
        rec.stressUniforms.uHotspotCount.value = 0;
        continue;
      }

      const mat = matrices.get(bodyId);
      if (mat) {
        rec.stressMesh.matrixAutoUpdate = false;
        rec.stressMesh.matrix.copy(mat);
        rec.stressMesh.matrixWorldNeedsUpdate = true;
      }

      const top =
        list.length > MAX_SHADER_HOTSPOTS
          ? [...list].sort((a, b) => b.stress - a.stress).slice(0, MAX_SHADER_HOTSPOTS)
          : list;
      const vecs = rec.stressUniforms.uHotspots.value;
      for (let i = 0; i < top.length; i += 1) {
        const h = top[i]!;
        vecs[i]!.set(h.pointMm[0], h.pointMm[1], h.pointMm[2], h.stress);
      }
      rec.stressUniforms.uHotspotCount.value = top.length;
      rec.stressUniforms.uRadiusMm.value = radiusMm;
      rec.stressMesh.visible = true;
    }
  }

  /** Renders a crisp emerald spin-ring + arrow gizmo on each motorized body. */
  updateMotors(motors: PhysicsMotorConfig[], matrices?: Map<string, THREE.Matrix4>): void {
    while (this.motorGroup.children.length > 0) {
      this.motorGroup.remove(this.motorGroup.children[0]!);
    }
    if (motors.length === 0) return;
    const zAxis = new THREE.Vector3(0, 0, 1);
    for (const motor of motors) {
      const rec = this.bodyOverlays.get(motor.bodyId);
      if (!rec) continue;
      const holder = new THREE.Group();
      const ring = new THREE.Line(this.motorRingGeo, this.motorRingMat);
      const tipAngle = Math.PI * 1.65;
      const arrow = new THREE.Mesh(this.motorArrowGeo, this.motorArrowMat);
      arrow.position.set(Math.cos(tipAngle), Math.sin(tipAngle), 0);
      // Tangent at tipAngle along +CCW direction is (-sin, cos, 0)
      arrow.rotation.z = tipAngle;
      holder.add(ring, arrow);

      const axis = new THREE.Vector3(motor.axis[0], motor.axis[1], motor.axis[2]).normalize();
      const dirAxis = motor.reversed ? axis.clone().negate() : axis;
      const axisQuat = new THREE.Quaternion().setFromUnitVectors(zAxis, dirAxis);

      const r = Math.max(8, rec.radiusMm * 0.65);
      const localMat = new THREE.Matrix4().compose(
        new THREE.Vector3(rec.comMm[0], rec.comMm[1], rec.comMm[2]),
        axisQuat,
        new THREE.Vector3(r, r, r),
      );
      const bodyMat = matrices?.get(motor.bodyId);
      if (bodyMat) {
        holder.matrixAutoUpdate = false;
        holder.matrix.copy(bodyMat).multiply(localMat);
        holder.matrixWorldNeedsUpdate = true;
      } else {
        holder.matrixAutoUpdate = false;
        holder.matrix.copy(localMat);
        holder.matrixWorldNeedsUpdate = true;
      }
      this.motorGroup.add(holder);
    }
  }

  updateGrabLine(
    grabLineMm: { from: [number, number, number]; to: [number, number, number] } | null,
    isBinding: boolean,
    sceneScaleMm: number,
  ): void {
    if (!grabLineMm) {
      this.grabLine.visible = false;
      this.grabAnchorDot.visible = false;
      this.grabTargetDot.visible = false;
      return;
    }
    const { from, to } = grabLineMm;
    const posAttr = this.grabLineGeo.getAttribute('position') as THREE.BufferAttribute;
    posAttr.setXYZ(0, from[0], from[1], from[2]);
    posAttr.setXYZ(1, to[0], to[1], to[2]);
    posAttr.needsUpdate = true;

    const dotR = Math.max(0.6, Math.min(3.0, sceneScaleMm * 0.015));
    this.grabAnchorDot.position.set(from[0], from[1], from[2]);
    this.grabAnchorDot.scale.setScalar(dotR);
    this.grabTargetDot.position.set(to[0], to[1], to[2]);
    this.grabTargetDot.scale.setScalar(dotR * 0.85);

    this.grabLineMat.color.setHex(isBinding ? 0xef4444 : 0xf59e0b);
    this.grabLine.visible = true;
    this.grabAnchorDot.visible = true;
    this.grabTargetDot.visible = true;
  }

  updateFloorAndGravity(opts: {
    visible: boolean;
    floorPointMm: [number, number, number] | null;
    floorNormal: [number, number, number];
    gravityDir: [number, number, number];
    gravityEnabled: boolean;
    sceneCenterMm: [number, number, number];
    sceneRadiusMm: number;
  }): void {
    if (!opts.visible) {
      this.floorGroup.visible = false;
      this.gravityArrow.visible = false;
      return;
    }

    const r = Math.max(25, opts.sceneRadiusMm * 1.45);
    if (opts.floorPointMm) {
      const n = new THREE.Vector3(...opts.floorNormal).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      this.floorGroup.position.set(opts.floorPointMm[0], opts.floorPointMm[1], opts.floorPointMm[2]);
      this.floorGroup.quaternion.copy(quat);
      this.floorDisc.scale.setScalar(r);
      this.floorRing.scale.setScalar(r);
      this.floorGroup.visible = true;
    } else {
      this.floorGroup.visible = false;
    }

    if (opts.gravityEnabled) {
      const g = new THREE.Vector3(...opts.gravityDir).normalize();
      const arrowLen = Math.max(10, Math.min(45, opts.sceneRadiusMm * 0.45));
      const refAxis = Math.abs(g.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
      const side = new THREE.Vector3().crossVectors(g, refAxis).normalize();
      const origin = new THREE.Vector3(...opts.sceneCenterMm)
        .addScaledVector(side, r * 0.82)
        .addScaledVector(g, -arrowLen * 0.5);
      this.gravityArrow.position.copy(origin);
      this.gravityArrow.setDirection(g);
      this.gravityArrow.setLength(arrowLen, arrowLen * 0.28, arrowLen * 0.16);
      this.gravityArrow.visible = true;
    } else {
      this.gravityArrow.visible = false;
    }
  }

  private disposeSurfaces(): void {
    for (const rec of this.bodyOverlays.values()) {
      this.surfaceGroup.remove(rec.pinMesh, rec.stressMesh);
      rec.geometry.dispose();
      rec.stressMaterial.dispose();
    }
    this.bodyOverlays.clear();
  }

  clear(): void {
    this.disposeSurfaces();
    this.disposeFloorHover();
    while (this.motorGroup.children.length > 0) {
      this.motorGroup.remove(this.motorGroup.children[0]!);
    }
    this.grabLine.visible = false;
    this.grabAnchorDot.visible = false;
    this.grabTargetDot.visible = false;
    this.floorGroup.visible = false;
    this.gravityArrow.visible = false;
  }

  dispose(): void {
    this.disposeSurfaces();
    this.disposeFloorHover();
    this.floorHoverMat.dispose();
    this.motorRingGeo.dispose();
    this.motorRingMat.dispose();
    this.motorArrowGeo.dispose();
    this.motorArrowMat.dispose();
    this.pinMaterial.dispose();
    this.hoverPinMaterial.dispose();
    this.weldMaterial.dispose();
    this.grabLineGeo.dispose();
    this.grabLineMat.dispose();
    (this.grabAnchorDot.geometry as THREE.BufferGeometry).dispose();
    (this.grabAnchorDot.material as THREE.Material).dispose();
    (this.grabTargetDot.geometry as THREE.BufferGeometry).dispose();
    (this.grabTargetDot.material as THREE.Material).dispose();
    (this.floorDisc.geometry as THREE.BufferGeometry).dispose();
    (this.floorDisc.material as THREE.Material).dispose();
    (this.floorRing.geometry as THREE.BufferGeometry).dispose();
    (this.floorRing.material as THREE.Material).dispose();
  }
}
