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
import { buildSurfaceTextPreviewGeometry, uvToMappedSurface } from '../solid/surfaceText';
import { fromPlaneUv } from './planes';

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

function sampleEdge(toWorld: (uv: Uv) => THREE.Vector3, a: Uv, b: Uv, steps: number): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    out.push(toWorld([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]));
  }
  return out;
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
      const isCut = depth < 0;
      const previewMat = new THREE.MeshStandardMaterial({
        color: isCut ? 0xe06c75 : 0xf3dca2,
        transparent: true,
        opacity: isCut ? 0.55 : 0.72,
        roughness: 0.45,
        metalness: 0.08,
        side: THREE.DoubleSide,
        depthWrite: !isCut,
      });
      const mesh = new THREE.Mesh(previewGeo, previewMat);
      mesh.renderOrder = 60;
      group.add(mesh);
    }
    return;
  }

  let toWorld: ((uv: Uv) => THREE.Vector3) | null = null;
  let isCurved = false;

  if (session.mode === 'solid') {
    const target = session.solidTarget;
    if (!target) return;
    isCurved = target.frame.kind !== 'plane';
    toWorld = (uv: Uv) => {
      const { point, depthDir } = uvToMappedSurface(
        target.frame,
        uv[0],
        uv[1],
        session.wrapMode,
        session.viewFrame,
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

  // 0. Locked solid face indicator before box is drawn
  if (session.mode === 'solid' && session.solidTarget && !session.boxDraftStart && !findActiveTextItem(session)) {
    const c = toWorld([0, 0]);
    const dist = Math.max(camera.position.distanceTo(c), 0.1);
    const wpp =
      camera instanceof THREE.PerspectiveCamera
        ? (2 * dist * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(viewHeight, 1)
        : 0.1;
    const arm = Math.max(wpp * 14, 1.5);
    const uLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(sampleEdge(toWorld, [-arm, 0], [arm, 0], segSteps)),
      new THREE.LineBasicMaterial({ color: 0x4da3ff, depthTest: false }),
    );
    const vLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(sampleEdge(toWorld, [0, -arm], [0, arm], segSteps)),
      new THREE.LineBasicMaterial({ color: 0x4da3ff, depthTest: false }),
    );
    uLine.renderOrder = 90;
    vLine.renderOrder = 90;
    group.add(uLine, vLine);
  }

  // 1. Box placement rubber-band rectangle (hugs curved surfaces!)
  if (session.boxDraftStart && session.boxDraftEnd) {
    const a = session.boxDraftStart;
    const b = session.boxDraftEnd;
    const minX = Math.min(a[0], b[0]);
    const maxX = Math.max(a[0], b[0]);
    const minY = Math.min(a[1], b[1]);
    const maxY = Math.max(a[1], b[1]);
    const pts = [
      ...sampleEdge(toWorld, [minX, minY], [maxX, minY], segSteps),
      ...sampleEdge(toWorld, [maxX, minY], [maxX, maxY], segSteps).slice(1),
      ...sampleEdge(toWorld, [maxX, maxY], [minX, maxY], segSteps).slice(1),
      ...sampleEdge(toWorld, [minX, maxY], [minX, minY], segSteps).slice(1),
    ];
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: 0x4da3ff, depthTest: false });
    const line = new THREE.Line(geo, mat);
    line.renderOrder = 90;
    group.add(line);
    return;
  }

  // 2. Active text bounding box, handles, rotate knob, move arrows, and live contours / 3D preview
  const active = findActiveTextItem(session);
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

  // Solid mode: live 3D extruded mesh preview (outward emboss or negative cut).
  // The exact B-rep stays off unless the user turns B-rep preview on. With that
  // on, the mesh stays for a drag and while the kernel rebuilds, then the solid is the picture.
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
      const isCut = depth < 0;
      const previewMat = new THREE.MeshStandardMaterial({
        color: isCut ? 0xe06c75 : 0xf3dca2,
        transparent: true,
        opacity: isCut ? 0.55 : 0.72,
        roughness: 0.45,
        metalness: 0.08,
        side: THREE.DoubleSide,
        depthWrite: !isCut,
      });
      const mesh = new THREE.Mesh(previewGeo, previewMat);
      mesh.renderOrder = 60;
      group.add(mesh);
    }
  }

  // Projected contours on surface (in solid mode always, in sketch mode during live drag)
  if (session.mode === 'solid' || session.liveText) {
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
  const boxPts = [
    ...sampleEdge(toWorld, [min[0], min[1]], [max[0], min[1]], segSteps),
    ...sampleEdge(toWorld, [max[0], min[1]], [max[0], max[1]], segSteps).slice(1),
    ...sampleEdge(toWorld, [max[0], max[1]], [min[0], max[1]], segSteps).slice(1),
    ...sampleEdge(toWorld, [min[0], max[1]], [min[0], min[1]], segSteps).slice(1),
  ];
  const boxGeo = new THREE.BufferGeometry().setFromPoints(boxPts);
  const boxMat = new THREE.LineDashedMaterial({
    color: 0x9ec5fe,
    dashSize: Math.max(wpp * 6, 0.5),
    gapSize: Math.max(wpp * 4, 0.35),
    depthTest: false,
  });
  const boxLine = new THREE.Line(boxGeo, boxMat);
  boxLine.computeLineDistances();
  boxLine.renderOrder = 89;
  group.add(boxLine);

  const { handles, rotateStem, moveArrows } = handlesForTextBbox(min, max, wpp);

  // Rotate stem
  const stemGeo = new THREE.BufferGeometry().setFromPoints([toWorld(rotateStem[0]), toWorld(rotateStem[1])]);
  const stemMat = new THREE.LineBasicMaterial({ color: 0x4da3ff, depthTest: false });
  const stemLine = new THREE.Line(stemGeo, stemMat);
  stemLine.renderOrder = 89;
  group.add(stemLine);

  // Center move arrows
  for (const arrow of moveArrows) {
    const aGeo = new THREE.BufferGeometry().setFromPoints([toWorld(arrow.from), toWorld(arrow.to)]);
    const aMat = new THREE.LineBasicMaterial({ color: 0x6ea8fe, depthTest: false });
    const aLine = new THREE.Line(aGeo, aMat);
    aLine.renderOrder = 90;
    group.add(aLine);

    const tipPos = toWorld(arrow.to);
    const tipGeo = new THREE.CircleGeometry(Math.max(wpp * 3.5, 0.35), 12);
    const tipMat = new THREE.MeshBasicMaterial({ color: 0x6ea8fe, depthTest: false, side: THREE.DoubleSide });
    const tip = new THREE.Mesh(tipGeo, tipMat);
    tip.position.copy(tipPos);
    tip.quaternion.copy(camera.quaternion);
    tip.renderOrder = 91;
    group.add(tip);
  }

  // Corner squares, right spacing square, and blue circle rotate handle
  const sqSize = Math.max(wpp * 9, 0.7);
  const rotRadius = Math.max(wpp * 6, 0.55);
  for (const h of handles) {
    if (h.kind === 'move') continue;
    const pos = toWorld(h.uv);
    if (h.kind === 'rotate') {
      const geo = new THREE.CircleGeometry(rotRadius, 24);
      const mat = new THREE.MeshBasicMaterial({ color: 0x4da3ff, depthTest: false, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(pos);
      mesh.quaternion.copy(camera.quaternion);
      mesh.renderOrder = 92;
      group.add(mesh);
    } else {
      const color = h.kind === 'corner' ? 0xf3dca2 : 0x6ea8fe;
      const geo = new THREE.PlaneGeometry(sqSize, sqSize);
      const mat = new THREE.MeshBasicMaterial({ color, depthTest: false, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(pos);
      mesh.quaternion.copy(camera.quaternion);
      mesh.renderOrder = 92;
      group.add(mesh);
    }
  }
}
