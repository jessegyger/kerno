import * as THREE from 'three';
import type { DocumentModel } from '../core/document/types';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { readSketch } from '../sketch/model';
import type { Uv } from '../sketch/snaps';
import { useSketchStore } from '../sketch/store';
import { handlesForTextBbox } from '../sketch/textGesture';
import { useKernelStore } from '../kernel/client';
import { showSolidTextMeshPreview } from '../sketch/solidTextPreview';
import { findActiveTextItem, useTextSession } from '../sketch/textSession';
import {
  buildSurfaceTextPreviewGeometry,
  usesBodySurfaceWrap,
  uvToMappedSurface,
} from '../solid/surfaceText';
import { themeColor } from '../ui/theme';
import { applyAppearanceToMaterial, ensureBoxProjectedUvs } from './appearanceTextures';
import { fromPlaneUv } from './planes';
import { MESH_MODE_TINT_HEX, MESH_MODE_TINT_STRENGTH } from './threadPreview';

function addSolidTextPreviewMeshes(
  group: THREE.Group,
  doc: DocumentModel,
  bodyId: string,
  previewGeo: THREE.BufferGeometry,
  depth: number,
  meshTint = false,
): void {
  const isCut = depth < 0;
  if (isCut) {
    const cutMat = new THREE.MeshStandardMaterial({
      color: '#e03e36',
      transparent: false,
      opacity: 1,
      roughness: 0.38,
      metalness: 0.06,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(previewGeo, cutMat);
    mesh.renderOrder = 60;
    group.add(mesh);

    // Subtle X-ray pass so the cut depth into the body stays legible from outside
    const xrayMat = new THREE.MeshBasicMaterial({
      color: '#e03e36',
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
    });
    const xrayMesh = new THREE.Mesh(previewGeo.clone(), xrayMat);
    xrayMesh.renderOrder = 61;
    group.add(xrayMesh);

    const edgeGeo = new THREE.EdgesGeometry(previewGeo, 28);
    const edgeMat = new THREE.LineBasicMaterial({
      color: '#ff5247',
      transparent: false,
      opacity: 1,
    });
    const edges = new THREE.LineSegments(edgeGeo, edgeMat);
    edges.renderOrder = 62;
    group.add(edges);
    return;
  }

  const faceColor = themeColor('solid-face');
  const bodyApp = doc.bodies?.[bodyId]?.appearance;
  ensureBoxProjectedUvs(previewGeo);
  const baseColor = new THREE.Color(faceColor);
  if (meshTint && !bodyApp) {
    baseColor.lerp(new THREE.Color(MESH_MODE_TINT_HEX), MESH_MODE_TINT_STRENGTH);
  }
  const previewMat = new THREE.MeshStandardMaterial({
    color: baseColor,
    transparent: false,
    opacity: 1,
    roughness: 0.34,
    metalness: 0.12,
    envMapIntensity: 0.22,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: true,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  if (bodyApp) {
    applyAppearanceToMaterial(previewMat, bodyApp, faceColor, 0.34, 0.12, 1);
  }
  const mesh = new THREE.Mesh(previewGeo, previewMat);
  mesh.renderOrder = 60;
  group.add(mesh);

  const edgeGeo = new THREE.EdgesGeometry(previewGeo, 28);
  const edgeMat = new THREE.LineBasicMaterial({
    color: themeColor('solid-edge'),
    transparent: false,
    opacity: 1,
  });
  const edges = new THREE.LineSegments(edgeGeo, edgeMat);
  edges.renderOrder = 61;
  group.add(edges);
}

function disposeGroup(group: THREE.Group) {
  while (group.children.length > 0) {
    const child = group.children.pop()!;
    if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.LineSegments) {
      child.geometry.dispose();
      if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
      else child.material.dispose();
    }
  }
}

/**
 * Sample an edge from `a` to `b` in UV space, splitting into separate polyline chunks whenever
 * consecutive samples jump across a 3-way corner chart discontinuity so the bounding box never
 * draws a folded diagonal line across a corner.
 */
function sampleEdgeChunks(toWorld: (uv: Uv) => THREE.Vector3, a: Uv, b: Uv, steps: number): THREE.Vector3[][] {
  const stepUvLen = Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.max(steps, 1);
  const jumpLimit = Math.max(stepUvLen * 2.4, 1.5);
  const chunks: THREE.Vector3[][] = [];
  let cur: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const pt = toWorld([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    if (cur.length > 0 && pt.distanceTo(cur[cur.length - 1]!) > jumpLimit) {
      if (cur.length >= 2) chunks.push(cur);
      cur = [pt];
    } else {
      cur.push(pt);
    }
  }
  if (cur.length >= 2) chunks.push(cur);
  return chunks;
}

function addDashedBoxEdge(
  group: THREE.Group,
  pts: THREE.Vector3[],
  wpp: number,
  color = 0x9ec5fe,
  dashed = true,
): void {
  if (pts.length < 2) return;
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = dashed
    ? new THREE.LineDashedMaterial({
        color,
        dashSize: Math.max(wpp * 6, 0.5),
        gapSize: Math.max(wpp * 4, 0.35),
        depthTest: false,
      })
    : new THREE.LineBasicMaterial({ color, depthTest: false });
  const line = new THREE.Line(geo, mat);
  if (dashed) line.computeLineDistances();
  line.renderOrder = dashed ? 89 : 90;
  group.add(line);
}

export function syncTextOverlay(
  group: THREE.Group,
  doc: DocumentModel,
  camera: THREE.Camera,
  viewHeight: number,
): void {
  disposeGroup(group);
  const session = useTextSession.getState();
  if (!session.active) {
    if (session.mode === 'sketch' && session.sketchId && session.liveText) {
      const feat = doc.features.find((f) => f.id === session.sketchId);
      const sk = feat ? readSketch(feat) : null;
      if (sk) {
        const toW = (uv: Uv) => fromPlaneUv(uv, sk.plane, sk.placement);
        for (const ring of session.liveText.contours) {
          if (ring.length < 3) continue;
          const pts = ring.map(toW);
          pts.push(pts[0]!);
          const geo = new THREE.BufferGeometry().setFromPoints(pts);
          const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false });
          const line = new THREE.Line(geo, mat);
          line.renderOrder = 88;
          group.add(line);
        }
        // Subtle bright fill so dragged text stays vivid and never looks dim
        const { min, max } = session.liveText.bbox;
        const corners = [
          toW([min[0], min[1]]),
          toW([max[0], min[1]]),
          toW([max[0], max[1]]),
          toW([min[0], max[1]]),
          toW([min[0], min[1]]),
        ];
        const boxGeo = new THREE.BufferGeometry().setFromPoints(corners);
        const boxMat = new THREE.LineBasicMaterial({
          color: 0x7dd3fc,
          transparent: true,
          opacity: 0.45,
          depthTest: false,
        });
        const boxLine = new THREE.Line(boxGeo, boxMat);
        boxLine.renderOrder = 87;
        group.add(boxLine);
      }
      return;
    }
    const pending = session.pendingSolidPreview;
    if (!pending) return;
    let depth = 2;
    try {
      const ctx = parameterContext(doc);
      depth = lengthMm(pending.depthText || '2', ctx);
    } catch {
      depth = 2;
    }
    if (Math.abs(depth) > 1e-4) {
      const previewGeo = buildSurfaceTextPreviewGeometry(pending.target.frame, pending.text, depth, {
        wrapMode: pending.wrapMode,
        viewFrame: pending.viewFrame,
      });
      addSolidTextPreviewMeshes(group, doc, pending.target.bodyId, previewGeo, depth, session.meshMode);
    }
    return;
  }

  const active = findActiveTextItem(session);
  const activeAnchorUv: Uv | null = active
    ? [(active.bbox.min[0] + active.bbox.max[0]) * 0.5, (active.bbox.min[1] + active.bbox.max[1]) * 0.5]
    : null;

  let toWorld: ((uv: Uv) => THREE.Vector3) | null = null;
  let isCurved = false;

  if (session.mode === 'solid') {
    const target = session.solidTarget;
    if (!target) return;
    isCurved =
      session.wrapMode !== 'plane' &&
      (target.frame.kind !== 'plane' ||
        usesBodySurfaceWrap(target.frame, session.wrapMode) ||
        (session.wrapMode === 'view' && Boolean(target.frame.bodyMesh)));
    toWorld = (uv: Uv) => {
      const { point, depthDir } = uvToMappedSurface(
        target.frame,
        uv[0],
        uv[1],
        session.wrapMode,
        session.viewFrame,
        activeAnchorUv,
      );
      return new THREE.Vector3(
        point[0] + depthDir[0] * 0.06,
        point[1] + depthDir[1] * 0.06,
        point[2] + depthDir[2] * 0.06,
      );
    };
  } else {
    const skState = useSketchStore.getState();
    const sketchId = session.sketchId ?? skState.sketchId;
    if (!sketchId) return;
    const feature = doc.features.find((f) => f.id === sketchId);
    const record = feature ? readSketch(feature) : null;
    if (!record) return;
    toWorld = (uv: Uv) => fromPlaneUv(uv, record.plane, record.placement);
  }

  const segSteps = isCurved ? 20 : 1;

  // 1. Box placement rubber-band rectangle (hugs curved surfaces & wraps around corners!)
  if (session.boxDraftStart && session.boxDraftEnd) {
    const a = session.boxDraftStart;
    const b = session.boxDraftEnd;
    const minX = Math.min(a[0], b[0]);
    const maxX = Math.max(a[0], b[0]);
    const minY = Math.min(a[1], b[1]);
    const maxY = Math.max(a[1], b[1]);
    const rectEdges: Array<[Uv, Uv]> = [
      [[minX, minY], [maxX, minY]],
      [[maxX, minY], [maxX, maxY]],
      [[maxX, maxY], [minX, maxY]],
      [[minX, maxY], [minX, minY]],
    ];
    for (const [ea, eb] of rectEdges) {
      for (const chunk of sampleEdgeChunks(toWorld, ea, eb, segSteps)) {
        addDashedBoxEdge(group, chunk, 0.1, 0x4da3ff, false);
      }
    }
    return;
  }

  // 2. Active text bounding box, handles, rotate knob, move arrows, and live contours / 3D preview
  if (!active) return;

  const centerWorld = toWorld([
    (active.bbox.min[0] + active.bbox.max[0]) * 0.5,
    (active.bbox.min[1] + active.bbox.max[1]) * 0.5,
  ]);
  const dist = Math.max(camera.position.distanceTo(centerWorld), 0.1);
  const wpp =
    camera instanceof THREE.PerspectiveCamera
      ? (2 * dist * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(viewHeight, 1)
      : camera instanceof THREE.OrthographicCamera
        ? (camera.top - camera.bottom) / (camera.zoom * Math.max(viewHeight, 1))
        : 0.1;

  // Solid mode: live 3D opaque extruded mesh preview (outward emboss or negative cut).
  let drewSolidMeshPreview = false;
  if (session.mode === 'solid' && session.solidTarget) {
    let depth = 2;
    try {
      const ctx = parameterContext(doc);
      depth = lengthMm(session.depthText.trim() || '2', ctx);
    } catch {
      depth = 2;
    }
    const featureCommitted =
      !!session.editingFeatureId && doc.features.some((feature) => feature.id === session.editingFeatureId);
    const kernelStatus = useKernelStore.getState().status;
    const kernelBusy =
      kernelStatus === 'regenerating' || kernelStatus === 'loading_model' || kernelStatus === 'loading_worker';
    const showPreview = showSolidTextMeshPreview({
      brepPreview: session.brepPreview,
      featureCommitted,
      live: session.liveText != null,
      kernelBusy,
    });
    if (showPreview && Math.abs(depth) > 1e-4) {
      const previewGeo = buildSurfaceTextPreviewGeometry(session.solidTarget.frame, active, depth, {
        wrapMode: session.wrapMode,
        viewFrame: session.viewFrame,
      });
      addSolidTextPreviewMeshes(group, doc, session.solidTarget.bodyId, previewGeo, depth, session.meshMode);
      drewSolidMeshPreview = true;
    }
  }

  // Projected contours on surface (in sketch mode during live drag, or solid mode when 3D solid mesh preview is off)
  if ((session.mode === 'solid' && !drewSolidMeshPreview) || (session.mode === 'sketch' && session.liveText)) {
    for (const ring of active.contours) {
      if (ring.length < 3) continue;
      const pts = ring.map((uv) => toWorld!(uv));
      pts.push(pts[0]!);
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, depthTest: false });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = 88;
      group.add(line);
    }
  }

  const { min, max } = active.bbox;
  const boxEdges: Array<[Uv, Uv]> = [
    [[min[0], min[1]], [max[0], min[1]]],
    [[max[0], min[1]], [max[0], max[1]]],
    [[max[0], max[1]], [min[0], max[1]]],
    [[min[0], max[1]], [min[0], min[1]]],
  ];
  for (const [ea, eb] of boxEdges) {
    for (const chunk of sampleEdgeChunks(toWorld, ea, eb, segSteps)) {
      addDashedBoxEdge(group, chunk, wpp, 0x9ec5fe, true);
    }
  }

  const { handles, rotateStem, moveArrows } = handlesForTextBbox(min, max, wpp);

  // Rotate stem
  const stemGeo = new THREE.BufferGeometry().setFromPoints([toWorld(rotateStem[0]), toWorld(rotateStem[1])]);
  const stemMat = new THREE.LineBasicMaterial({ color: 0x4da3ff, depthTest: false });
  const stemLine = new THREE.Line(stemGeo, stemMat);
  stemLine.renderOrder = 89;
  group.add(stemLine);

  // Center axis-constrained move arrows (U = horizontal right/left, V = vertical up/down)
  for (const arrow of moveArrows) {
    const axis: 'u' | 'v' = arrow.dir[0] !== 0 ? 'u' : 'v';
    const isActiveAxis = session.activeMoveAxis === axis;
    const arrowColor = isActiveAxis ? 0xfbbf24 : 0x6ea8fe;
    const aGeo = new THREE.BufferGeometry().setFromPoints([toWorld(arrow.from), toWorld(arrow.to)]);
    const aMat = new THREE.LineBasicMaterial({ color: arrowColor, depthTest: false });
    const aLine = new THREE.Line(aGeo, aMat);
    aLine.renderOrder = isActiveAxis ? 93 : 90;
    group.add(aLine);

    const tipPos = toWorld(arrow.to);
    const tipPx = isActiveAxis ? 5.0 : 3.5;
    const tipGeo = new THREE.CircleGeometry(1, 14);
    const tipMat = new THREE.MeshBasicMaterial({ color: arrowColor, depthTest: false, side: THREE.DoubleSide });
    const tip = new THREE.Mesh(tipGeo, tipMat);
    tip.position.copy(tipPos);
    tip.quaternion.copy(camera.quaternion);
    tip.scale.setScalar(Math.max(wpp * tipPx, 0.01));
    tip.userData = { textHandleBasePx: tipPx, textHandleMinWorld: 0.01 };
    tip.renderOrder = isActiveAxis ? 94 : 91;
    group.add(tip);
  }

  // Corner squares, right spacing square, and blue circle rotate handle (unit geometry scaled smoothly every frame)
  const sqPx = 9;
  const rotPx = 6;
  const sqSize = Math.max(wpp * sqPx, 0.02);
  const rotRadius = Math.max(wpp * rotPx, 0.015);
  for (const h of handles) {
    if (h.kind === 'move') continue;
    const pos = toWorld(h.uv);
    if (h.kind === 'rotate') {
      const geo = new THREE.CircleGeometry(1, 24);
      const mat = new THREE.MeshBasicMaterial({ color: 0x4da3ff, depthTest: false, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(pos);
      mesh.quaternion.copy(camera.quaternion);
      mesh.scale.setScalar(rotRadius);
      mesh.userData = { textHandleBasePx: rotPx, textHandleMinWorld: 0.015 };
      mesh.renderOrder = 92;
      group.add(mesh);
    } else {
      const color = h.kind === 'corner' ? 0xf3dca2 : 0x6ea8fe;
      const geo = new THREE.PlaneGeometry(1, 1);
      const mat = new THREE.MeshBasicMaterial({ color, depthTest: false, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(pos);
      mesh.quaternion.copy(camera.quaternion);
      mesh.scale.setScalar(sqSize);
      mesh.userData = { textHandleBasePx: sqPx, textHandleMinWorld: 0.02 };
      mesh.renderOrder = 92;
      group.add(mesh);
    }
  }
}

/**
 * Smoothly rescale & billboard all text grab handles on every render frame so they
 * stay the exact same screen pixel size while zooming and orbiting (like the Move gizmo).
 */
export function poseTextOverlayHandles(
  group: THREE.Group,
  camera: THREE.Camera,
  viewHeight: number,
): void {
  if (group.children.length === 0) return;
  const vh = Math.max(viewHeight, 1);
  for (const child of group.children) {
    const ud = child.userData as { textHandleBasePx?: number; textHandleMinWorld?: number } | undefined;
    if (!ud?.textHandleBasePx) continue;
    const dist = Math.max(camera.position.distanceTo(child.position), 0.1);
    const wpp =
      camera instanceof THREE.PerspectiveCamera
        ? (2 * dist * Math.tan((camera.fov * Math.PI) / 360)) / vh
        : camera instanceof THREE.OrthographicCamera
          ? (camera.top - camera.bottom) / (camera.zoom * vh)
          : 0.1;
    const s = Math.max(wpp * ud.textHandleBasePx, ud.textHandleMinWorld ?? 0.01);
    child.scale.setScalar(s);
    child.quaternion.copy(camera.quaternion);
  }
}
