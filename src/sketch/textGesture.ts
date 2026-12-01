import * as THREE from 'three';
import { useDocumentStore } from '../core/commands/store';
import { uvToMappedSurface, uvToSurface, worldToMappedUv, type Vec3 } from '../solid/surfaceText';
import { faceFromHit, solidFaceUserData } from '../viewport/pointerMath';
import { fromPlaneUv, toPlaneUv } from '../viewport/planes';
import type { ToolGesture, ToolGestureHost, ToolPointer } from './gesture';
import { readSketch, sketchById } from './model';
import type { Uv } from './snaps';
import { useSketchStore } from './store';
import {
  bboxOfLoops,
  getCachedFont,
  loadFontFromUrl,
  recomputeText,
  recomputeTextSync,
  rotateTextAroundCenter,
  scaleTextAroundCenter,
  textBboxCenter,
  type SketchText,
} from './text';
import { findActiveTextItem, registerBeforeTextUndo, useTextSession, type TextSessionState } from './textSession';

export type TextHandleKind = 'corner' | 'right' | 'rotate' | 'move';

export interface TextHandlePoint {
  kind: TextHandleKind;
  corner?: 0 | 1 | 2 | 3;
  uv: Uv;
}

export function handlesForTextBbox(
  min: Uv,
  max: Uv,
  wpp: number,
): { handles: TextHandlePoint[]; rotateStem: [Uv, Uv]; moveArrows: { dir: Uv; from: Uv; to: Uv }[] } {
  const midX = (min[0] + max[0]) * 0.5;
  const midY = (min[1] + max[1]) * 0.5;
  const h = Math.max(max[1] - min[1], 1e-3);
  const rotateOffset = Math.max(h * 0.25, wpp * 24, 2);
  const arrowLen = Math.max(wpp * 28, 3);
  return {
    handles: [
      { kind: 'corner', corner: 0, uv: [min[0], min[1]] },
      { kind: 'corner', corner: 1, uv: [max[0], min[1]] },
      { kind: 'corner', corner: 2, uv: [max[0], max[1]] },
      { kind: 'corner', corner: 3, uv: [min[0], max[1]] },
      { kind: 'right', uv: [max[0], midY] },
      { kind: 'rotate', uv: [midX, max[1] + rotateOffset] },
      { kind: 'move', uv: [midX, midY] },
    ],
    rotateStem: [
      [midX, max[1]],
      [midX, max[1] + rotateOffset],
    ],
    moveArrows: [
      { dir: [1, 0], from: [midX, midY], to: [midX + arrowLen, midY] },
      { dir: [0, 1], from: [midX, midY], to: [midX, midY + arrowLen] },
    ],
  };
}

interface ActiveDrag {
  kind: TextHandleKind;
  startUv: Uv;
  lastUv: Uv;
  startText: SketchText;
  startAngle: number;
  center: Uv;
  lastFont?: Awaited<ReturnType<typeof loadFontFromUrl>> | null;
}

interface BoxPlacementDrag {
  startUv: Uv;
  lastUv: Uv;
  startX: number;
  startY: number;
  moved: boolean;
}

let activeDrag: ActiveDrag | null = null;
let boxDrag: BoxPlacementDrag | null = null;
/** Press on an unpicked face. A click only selects it. A drag also starts the text rectangle. */
let facePickDrag: BoxPlacementDrag | null = null;
let dragSeq = 0;

function wppAtPoint(host: ToolGestureHost, pt: THREE.Vector3): number {
  const dist = Math.max(host.camera.position.distanceTo(pt), 0.1);
  if (host.camera instanceof THREE.PerspectiveCamera) {
    return (2 * dist * Math.tan((host.camera.fov * Math.PI) / 360)) / Math.max(host.viewHeight, 1);
  }
  if (host.camera instanceof THREE.OrthographicCamera) {
    return (host.camera.top - host.camera.bottom) / (host.camera.zoom * Math.max(host.viewHeight, 1));
  }
  return 0.1;
}

function setRayFromEvent(event: ToolPointer, host: ToolGestureHost): boolean {
  if (!host.dom) return false;
  const rect = host.dom.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  host.raycaster.setFromCamera(ndc, host.camera);
  return true;
}

function uvToWorldForSession(session: TextSessionState, uv: Uv): THREE.Vector3 | null {
  if (session.mode === 'solid') {
    const target = session.solidTarget;
    if (!target) return null;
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
  }
  const sk = useSketchStore.getState();
  const sketchId = session.sketchId ?? sk.sketchId;
  if (!sketchId) return null;
  const doc = useDocumentStore.getState().document;
  const feature = doc.features.find((f) => f.id === sketchId);
  const record = feature ? readSketch(feature) : null;
  if (!record) return null;
  return fromPlaneUv(uv, record.plane, record.placement);
}

function worldToScreen(world: THREE.Vector3, host: ToolGestureHost): { x: number; y: number } | null {
  if (!host.dom) return null;
  const rect = host.dom.getBoundingClientRect();
  const projected = world.clone().project(host.camera);
  return {
    x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
    y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
  };
}

/**
 * Raycast onto the active sketch plane or solid surface.
 * When `tangentAnchorUv` is provided, projects onto the local tangent plane at that UV
 * (ideal for resize/spacing/rotate handle drags so dragging past a face border never jumps).
 */
function rayToActiveUv(
  event: ToolPointer,
  host: ToolGestureHost,
  options?: { refUv?: Uv; tangentAnchorUv?: Uv },
): { uv: Uv; wpp: number } | null {
  if (!setRayFromEvent(event, host)) return null;
  const session = useTextSession.getState();

  if (session.mode === 'solid') {
    const target = session.solidTarget;
    if (!target) return null;

    if (session.wrapMode === 'view' && session.viewFrame) {
      const vf = session.viewFrame;
      const origin = new THREE.Vector3(...vf.origin);
      const normal = new THREE.Vector3(...vf.normal).normalize();
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
      const hit = host.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
      if (hit) {
        return {
          uv: worldToMappedUv(target.frame, [hit.x, hit.y, hit.z], 'view', vf, options?.refUv),
          wpp: wppAtPoint(host, hit),
        };
      }
    }

    if (target.frame.kind === 'plane') {
      const origin = new THREE.Vector3(...target.frame.origin);
      const normal = new THREE.Vector3(...target.frame.normal).normalize();
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
      const hit = host.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
      if (!hit) return null;
      return {
        uv: worldToMappedUv(target.frame, [hit.x, hit.y, hit.z], session.wrapMode, session.viewFrame, options?.refUv),
        wpp: wppAtPoint(host, hit),
      };
    }

    if (options?.tangentAnchorUv) {
      const anchor = uvToSurface(target.frame, options.tangentAnchorUv[0], options.tangentAnchorUv[1]);
      const origin = new THREE.Vector3(...anchor.point);
      const normal = new THREE.Vector3(...anchor.normal).normalize();
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
      const hit = host.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
      if (hit) {
        const aheadU = uvToSurface(target.frame, options.tangentAnchorUv[0] + 0.1, options.tangentAnchorUv[1]);
        const aheadV = uvToSurface(target.frame, options.tangentAnchorUv[0], options.tangentAnchorUv[1] + 0.1);
        const uAxis = new THREE.Vector3(
          aheadU.point[0] - anchor.point[0],
          aheadU.point[1] - anchor.point[1],
          aheadU.point[2] - anchor.point[2],
        ).normalize();
        const vAxis = new THREE.Vector3(
          aheadV.point[0] - anchor.point[0],
          aheadV.point[1] - anchor.point[1],
          aheadV.point[2] - anchor.point[2],
        ).normalize();
        const delta = hit.clone().sub(origin);
        return {
          uv: [
            options.tangentAnchorUv[0] + delta.dot(uAxis),
            options.tangentAnchorUv[1] + delta.dot(vAxis),
          ],
          wpp: wppAtPoint(host, hit),
        };
      }
    }

    const hits = host.raycaster.intersectObjects(host.solidGroup.children, true);
    const sameFaceHit = hits.find((h) => {
      if (!solidFaceUserData(h.object.userData)) return false;
      const ud = h.object.userData as { bodyId?: string; faceName?: string; pickToken?: string };
      if (ud.bodyId !== target.bodyId) return false;
      if (target.pickToken && ud.pickToken) return ud.pickToken === target.pickToken;
      return !target.faceName || ud.faceName === target.faceName;
    });
    if (sameFaceHit) {
      const pt: Vec3 = [sameFaceHit.point.x, sameFaceHit.point.y, sameFaceHit.point.z];
      return {
        uv: worldToMappedUv(target.frame, pt, session.wrapMode, session.viewFrame, options?.refUv),
        wpp: wppAtPoint(host, sameFaceHit.point),
      };
    }

    // Fallback onto tangent plane at refUv or frame.origin if ray misses the solid face
    const fallbackSurf = options?.refUv
      ? uvToSurface(target.frame, options.refUv[0], options.refUv[1])
      : null;
    const origin = new THREE.Vector3(...(fallbackSurf ? fallbackSurf.point : target.frame.origin));
    const uVec = new THREE.Vector3(...target.frame.uDir);
    const vVec = new THREE.Vector3(...target.frame.vDir);
    const normal = fallbackSurf
      ? new THREE.Vector3(...fallbackSurf.normal).normalize()
      : new THREE.Vector3().crossVectors(uVec, vVec).normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);
    const hit = host.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
    if (!hit) return null;
    return {
      uv: worldToMappedUv(target.frame, [hit.x, hit.y, hit.z], session.wrapMode, session.viewFrame, options?.refUv),
      wpp: wppAtPoint(host, hit),
    };
  }

  const sk = useSketchStore.getState();
  const sketchId = session.sketchId ?? sk.sketchId;
  if (!sketchId) return null;
  const doc = useDocumentStore.getState().document;
  const feature = doc.features.find((f) => f.id === sketchId);
  const record = feature ? readSketch(feature) : null;
  if (!record) return null;

  const origin = fromPlaneUv([0, 0], record.plane, record.placement);
  const uAxis = fromPlaneUv([1, 0], record.plane, record.placement).sub(origin).normalize();
  const vAxis = fromPlaneUv([0, 1], record.plane, record.placement).sub(origin).normalize();
  const normal = new THREE.Vector3().crossVectors(uAxis, vAxis).normalize();
  const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, origin);

  const hit = host.raycaster.ray.intersectPlane(plane, new THREE.Vector3());
  if (!hit) return null;
  return {
    uv: toPlaneUv(hit, record.plane, record.placement),
    wpp: wppAtPoint(host, hit),
  };
}

/** Screen-space pixel hit-testing so handles grab cleanly at any zoom and on any curve. */
function hitHandleScreen(
  event: ToolPointer,
  host: ToolGestureHost,
  session: TextSessionState,
  text: SketchText,
  wpp: number,
  uv: Uv | null,
): TextHandleKind | null {
  const { handles } = handlesForTextBbox(text.bbox.min, text.bbox.max, wpp);
  let bestKind: TextHandleKind | null = null;
  let bestDist = 18; // px radius

  // Check rotate -> corner -> right -> move center in screen pixels
  const priority: TextHandleKind[] = ['rotate', 'corner', 'right', 'move'];
  for (const kind of priority) {
    for (const h of handles) {
      if (h.kind !== kind) continue;
      const world = uvToWorldForSession(session, h.uv);
      if (!world) continue;
      const scr = worldToScreen(world, host);
      if (!scr) continue;
      const d = Math.hypot(event.clientX - scr.x, event.clientY - scr.y);
      const tol = kind === 'rotate' ? 20 : 16;
      if (d <= tol && d < bestDist) {
        bestDist = d;
        bestKind = kind;
      }
    }
    if (bestKind) return bestKind;
  }

  // Clicking anywhere on or slightly around the text bbox moves it smoothly
  const movePad = Math.max(wpp * 10, 1.0);
  if (
    uv &&
    uv[0] >= text.bbox.min[0] - movePad &&
    uv[0] <= text.bbox.max[0] + movePad &&
    uv[1] >= text.bbox.min[1] - movePad &&
    uv[1] <= text.bbox.max[1] + movePad
  ) {
    return 'move';
  }
  return null;
}

export const textGesture: ToolGesture = {
  claimPointerDown(event, host) {
    const session = useTextSession.getState();
    if (!session.active) return false;
    const active = findActiveTextItem(session);
    if (!active) return false;
    const center = textBboxCenter(active.bbox);
    const centerWorld = uvToWorldForSession(session, center);
    const wpp = centerWorld ? wppAtPoint(host, centerWorld) : 0.1;
    const hit = rayToActiveUv(event, host, { refUv: center });
    const kind = hitHandleScreen(event, host, session, active, wpp, hit?.uv ?? null);
    if (!kind) return false;

    const dragUv =
      kind === 'move'
        ? (hit?.uv ?? center)
        : (rayToActiveUv(event, host, { tangentAnchorUv: center })?.uv ?? hit?.uv ?? center);
    const cached = getCachedFont(active.fontUrl);
    activeDrag = {
      kind,
      startUv: dragUv,
      lastUv: dragUv,
      startText: active,
      startAngle: Math.atan2(dragUv[1] - center[1], dragUv[0] - center[0]),
      center,
      lastFont: cached,
    };
    if (!cached) {
      void loadFontFromUrl(active.fontUrl).then((font) => {
        if (activeDrag) activeDrag.lastFont = font;
      });
    }
    host.setCursor(kind === 'move' ? 'grabbing' : kind === 'rotate' ? 'grabbing' : 'nwse-resize');
    return true;
  },

  claimPointerMove(event, host) {
    const session = useTextSession.getState();
    if (!session.active) return false;

    if (activeDrag) {
      const drag = activeDrag;
      const base = drag.startText;
      const hit =
        drag.kind === 'move'
          ? rayToActiveUv(event, host, { refUv: drag.lastUv })
          : rayToActiveUv(event, host, { tangentAnchorUv: drag.center });
      if (!hit) return true;
      drag.lastUv = hit.uv;

      if (drag.kind === 'move') {
        const dx = hit.uv[0] - drag.startUv[0];
        const dy = hit.uv[1] - drag.startUv[1];
        const shift = (p: Uv): Uv => [p[0] + dx, p[1] + dy];
        session.previewLive({
          ...base,
          origin: shift(base.origin),
          contours: base.contours.map((loop) => loop.map(shift)),
          bbox: { min: shift(base.bbox.min), max: shift(base.bbox.max) },
        });
        return true;
      }

      if (drag.kind === 'rotate') {
        const curAngle = Math.atan2(hit.uv[1] - drag.center[1], hit.uv[0] - drag.center[0]);
        const baseAngle = base.angle ?? 0;
        let nextAngle = baseAngle + (curAngle - drag.startAngle);
        if (event.shiftKey) {
          const step = Math.PI / 12;
          nextAngle = Math.round(nextAngle / step) * step;
        } else {
          const quarter = Math.PI / 2;
          const snappedQuarter = Math.round(nextAngle / quarter) * quarter;
          const detentRad = (6 * Math.PI) / 180;
          if (Math.abs(nextAngle - snappedQuarter) <= detentRad) {
            nextAngle = snappedQuarter;
          }
        }
        session.previewLive(rotateTextAroundCenter(base, nextAngle - baseAngle));
        return true;
      }

      if (drag.kind === 'corner') {
        const startDist = Math.max(
          Math.hypot(drag.startUv[0] - drag.center[0], drag.startUv[1] - drag.center[1]),
          0.25,
        );
        const curDist = Math.max(
          Math.hypot(hit.uv[0] - drag.center[0], hit.uv[1] - drag.center[1]),
          0.1,
        );
        const factor = Math.max(0.1, Math.min(20, curDist / startDist));
        const { origin, sizeMm } = scaleTextAroundCenter(base, factor);
        const f = sizeMm / Math.max(base.sizeMm, 1e-3);
        const scalePt = (p: Uv): Uv => [
          drag.center[0] + (p[0] - drag.center[0]) * f,
          drag.center[1] + (p[1] - drag.center[1]) * f,
        ];
        const nextContours = base.contours.map((loop) => loop.map(scalePt));
        session.previewLive({
          ...base,
          origin,
          sizeMm,
          contours: nextContours,
          bbox: bboxOfLoops(nextContours),
        });
        return true;
      }

      if (drag.kind === 'right') {
        const dx = hit.uv[0] - drag.startUv[0];
        const charCount = Math.max(base.content.length - 1, 1);
        const nextTracking = Math.max(-base.sizeMm * 0.4, base.tracking + dx / charCount);
        const font = drag.lastFont ?? getCachedFont(base.fontUrl);
        if (font) {
          const { contours, bbox } = recomputeTextSync({ ...base, tracking: nextTracking }, base.origin, font);
          session.previewLive({
            ...base,
            tracking: nextTracking,
            contours,
            bbox,
          });
          return true;
        }
        const seq = ++dragSeq;
        void recomputeText({ ...base, tracking: nextTracking }, base.origin).then(({ contours, bbox }) => {
          if (seq !== dragSeq || !activeDrag) return;
          useTextSession.getState().previewLive({
            ...base,
            tracking: nextTracking,
            contours,
            bbox,
          });
        });
        return true;
      }
    }

    if (facePickDrag) {
      const drag = facePickDrag;
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 6) {
        drag.moved = true;
      }
      const hit = rayToActiveUv(event, host, { refUv: drag.lastUv });
      if (hit) drag.lastUv = hit.uv;
      if (drag.moved) session.setBoxDraft(drag.startUv, drag.lastUv);
      host.setCursor('crosshair');
      return true;
    }

    // Hover feedback over solid face when waiting for face pick
    if (session.mode === 'solid' && !session.solidTarget) {
      if (setRayFromEvent(event, host)) {
        const hit = host.raycaster
          .intersectObjects(host.solidGroup.children, true)
          .find((h) => solidFaceUserData(h.object.userData));
        const ud = hit?.object.userData as { pickToken?: string; faceName?: string } | undefined;
        const hoverKey = ud?.pickToken || ud?.faceName || null;
        host.hoverFace?.(hoverKey);
        host.setCursor(hit ? 'pointer' : 'default');
      }
      return true;
    }

    // Hover feedback over handles
    const active = findActiveTextItem(session);
    if (active) {
      const center = textBboxCenter(active.bbox);
      const centerWorld = uvToWorldForSession(session, center);
      const wpp = centerWorld ? wppAtPoint(host, centerWorld) : 0.1;
      const hit = rayToActiveUv(event, host, { refUv: center });
      const kind = hitHandleScreen(event, host, session, active, wpp, hit?.uv ?? null);
      if (kind) {
        host.hoverFace?.(null);
        host.setCursor(
          kind === 'move' ? 'move' : kind === 'rotate' ? 'grab' : kind === 'right' ? 'ew-resize' : 'nwse-resize',
        );
        return true;
      }
    }
    if (session.mode === 'solid' && session.solidTarget) {
      host.hoverFace?.(null);
      host.setCursor(active ? 'default' : 'crosshair');
      return true;
    }
    return false;
  },

  pointerDown(event, host) {
    const session = useTextSession.getState();
    if (!session.active) return false;

    // Solid mode, waiting for a face pick (planar or curved)
    if (session.mode === 'solid' && !session.solidTarget) {
      if (!setRayFromEvent(event, host)) return false;
      const hit = host.raycaster
        .intersectObjects(host.solidGroup.children, true)
        .find((h) => solidFaceUserData(h.object.userData));
      if (!hit) return false;
      const picked = faceFromHit(hit);
      // An imported STEP face keeps an empty kernel name. The pick token identifies it.
      if (!picked) return false;
      session.pickSolidFace(
        picked.bodyId,
        picked.faceName,
        [hit.point.x, hit.point.y, hit.point.z],
        picked.ref,
        picked.pickToken,
      );
      const uvHit = rayToActiveUv(event, host);
      const startUv = uvHit?.uv ?? [0, 0];
      facePickDrag = {
        startUv,
        lastUv: startUv,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
      };
      host.hoverFace?.(null);
      host.setCursor('crosshair');
      return true;
    }

    const hit = rayToActiveUv(event, host, {
      refUv: session.boxDraftEnd ?? session.boxDraftStart ?? undefined,
    });
    if (!hit) return false;

    // Clicking an existing sketch text selects it for editing
    if (session.mode === 'sketch' && !session.boxDraftStart) {
      const doc = useDocumentStore.getState().document;
      const sketchId = session.sketchId ?? useSketchStore.getState().sketchId;
      if (sketchId) {
        const feat = doc.features.find((f) => f.id === sketchId);
        const sk = feat ? readSketch(feat) : null;
        const hitText = (sk?.texts ?? []).find(
          (t) =>
            hit.uv[0] >= t.bbox.min[0] &&
            hit.uv[0] <= t.bbox.max[0] &&
            hit.uv[1] >= t.bbox.min[1] &&
            hit.uv[1] <= t.bbox.max[1],
        );
        if (hitText) {
          session.selectText(sketchId, hitText);
          return true;
        }
      }
    }

    // Once a solid or sketch text is already active/placed, don't let stray clicks start weird box-draft rectangles
    if (session.mode === 'solid' && session.solidText && !session.boxDraftStart) {
      return false;
    }
    if (session.mode === 'sketch' && session.activeTextId && !session.boxDraftStart) {
      return false;
    }

    // Two-click completion if a box draft start is already set
    if (session.boxDraftStart) {
      const start = session.boxDraftStart;
      const span = Math.hypot(hit.uv[0] - start[0], hit.uv[1] - start[1]);
      if (span >= 0.5) {
        void session.placeBox(start, hit.uv);
      } else {
        session.setBoxDraft(null, null);
      }
      boxDrag = null;
      return true;
    }

    // Start box placement (supports both press-drag-release and 2-click)
    boxDrag = {
      startUv: hit.uv,
      lastUv: hit.uv,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
    session.setBoxDraft(hit.uv, hit.uv);
    return true;
  },

  pointerMove(event, host) {
    const session = useTextSession.getState();
    if (!session.active) return false;
    if (!boxDrag && !session.boxDraftStart) return false;
    const hit = rayToActiveUv(event, host, {
      refUv: boxDrag?.lastUv ?? session.boxDraftEnd ?? session.boxDraftStart ?? undefined,
    });
    if (!hit) return false;
    if (boxDrag) {
      boxDrag.lastUv = hit.uv;
      if (Math.hypot(event.clientX - boxDrag.startX, event.clientY - boxDrag.startY) > 6) {
        boxDrag.moved = true;
      }
    }
    if (session.boxDraftStart) {
      session.setBoxDraft(session.boxDraftStart, hit.uv);
    }
    return true;
  },

  pointerUp(event, host) {
    if (facePickDrag) {
      const drag = facePickDrag;
      facePickDrag = null;
      if (!drag.moved) {
        useTextSession.getState().setBoxDraft(null, null);
        return;
      }
      const hit = rayToActiveUv(event, host, { refUv: drag.lastUv });
      const endUv = hit?.uv ?? useTextSession.getState().boxDraftEnd ?? drag.lastUv;
      const span = Math.hypot(endUv[0] - drag.startUv[0], endUv[1] - drag.startUv[1]);
      if (span >= 0.5) void useTextSession.getState().placeBox(drag.startUv, endUv);
      else useTextSession.getState().setBoxDraft(null, null);
      return;
    }
    if (activeDrag) {
      const kind = activeDrag.kind;
      activeDrag = null;
      const noun = useTextSession.getState().mode === 'solid' ? 'Solid Text' : 'Sketch Text';
      const label =
        kind === 'corner'
          ? `Resize ${noun}`
          : kind === 'move'
            ? `Move ${noun}`
            : kind === 'rotate'
              ? `Rotate ${noun}`
              : `Space ${noun}`;
      useTextSession.getState().commitLive(label);
      host.setCursor('default');
      return;
    }
    if (boxDrag) {
      const drag = boxDrag;
      boxDrag = null;
      if (drag.moved) {
        const hit = rayToActiveUv(event, host, { refUv: drag.lastUv });
        const endUv = hit?.uv ?? useTextSession.getState().boxDraftEnd ?? drag.lastUv;
        const span = Math.hypot(endUv[0] - drag.startUv[0], endUv[1] - drag.startUv[1]);
        if (span >= 0.5) {
          void useTextSession.getState().placeBox(drag.startUv, endUv);
        } else {
          useTextSession.getState().setBoxDraft(null, null);
        }
      }
    }
  },

  doubleClickOrder: 10,
  doubleClick(event, host) {
    const sketchNow = useSketchStore.getState();
    if (!sketchNow.sketchId || sketchNow.mode === 'draw' || sketchNow.mode === 'pick-plane' || sketchNow.constraintTool) {
      return false;
    }
    const sk = sketchById(useDocumentStore.getState().document, sketchNow.sketchId);
    const texts = sk?.texts ?? [];
    if (!sk || texts.length === 0) return false;
    const uv = host.sketchUvAt?.(sk.id);
    if (!uv) return false;
    const curve = host.pickedStrokeAt?.(event) ?? null;
    const hitText =
      (curve?.kind === 'line' && curve.sketchId === sk.id
        ? texts.find((text) => text.id === curve.lineId)
        : undefined) ??
      texts.find(
        (text) =>
          uv[0] >= text.bbox.min[0] &&
          uv[0] <= text.bbox.max[0] &&
          uv[1] >= text.bbox.min[1] &&
          uv[1] <= text.bbox.max[1],
      );
    if (!hitText) return false;
    useTextSession.getState().selectText(sk.id, hitText);
    return true;
  },
};

registerBeforeTextUndo(() => {
  const session = useTextSession.getState();
  const hadPlacement = activeDrag != null || boxDrag != null || facePickDrag != null || session.boxDraftStart != null;
  activeDrag = null;
  boxDrag = null;
  facePickDrag = null;
  dragSeq += 1;
  if (hadPlacement) {
    useTextSession.setState({ liveText: null, boxDraftStart: null, boxDraftEnd: null });
  }
  return hadPlacement;
});
