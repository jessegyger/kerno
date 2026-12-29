import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { AppearanceMaterialId, DocumentModel } from '../core/document/types';
import type { TessellatedSolid } from '../kernel/client';
import { PhysicsAudioEngine } from './physicsAudio';
import { ensureRapier, PhysicsWorldController } from './physicsEngine';
import { setPhysicsRuntimeBridge, usePhysicsStore } from './physicsSession';
import { applyDeferredThreadsToPhysicsSolids, extractPhysicsThreadPairs } from './threadCoupling';
import type { PhysicsViewportOverlay } from '../viewport/physicsOverlay';

interface UsePhysicsViewportArgs {
  displaySolids: TessellatedSolid[];
  document: DocumentModel;
  solidGroupRef: React.RefObject<THREE.Group>;
  edgeRef: React.RefObject<THREE.Group>;
  curveOutlineRef: React.RefObject<THREE.Group>;
  committedThreadsGroupRef?: React.RefObject<THREE.Group>;
  physicsOverlayRef: React.RefObject<PhysicsViewportOverlay | null>;
  markSceneDirtyRef: React.RefObject<(() => void) | null>;
  applyPhysicsTransformRef: React.MutableRefObject<() => void>;
  onPhysicsTransformsRef?: React.MutableRefObject<((matrices?: ReadonlyMap<string, THREE.Matrix4>) => void) | null>;
}

function computeSceneBounds(solids: TessellatedSolid[], gravityDir: [number, number, number]) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const gx = gravityDir[0];
  const gy = gravityDir[1];
  const gz = gravityDir[2];
  let maxDownProj = -Infinity;

  for (const solid of solids) {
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
        const proj = x * gx + y * gy + z * gz;
        if (proj > maxDownProj) maxDownProj = proj;
      }
    }
  }

  if (!Number.isFinite(minX)) {
    return {
      centerMm: [0, 0, 0] as [number, number, number],
      radiusMm: 40,
      autoFloorPointMm: [0, 0, -1] as [number, number, number],
    };
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const radiusMm = Math.max(10, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5);

  // Project center onto the lowest plane along gravityDir (0.5 mm below lowest point)
  const centerProj = cx * gx + cy * gy + cz * gz;
  const shift = maxDownProj + 0.5 - centerProj;
  const autoFloorPointMm: [number, number, number] = [
    cx + gx * shift,
    cy + gy * shift,
    cz + gz * shift,
  ];

  return {
    centerMm: [cx, cy, cz] as [number, number, number],
    radiusMm,
    autoFloorPointMm,
  };
}

function resetObjectTransform(obj: THREE.Object3D): void {
  if (!obj.matrixAutoUpdate) {
    obj.matrixAutoUpdate = true;
    obj.position.set(0, 0, 0);
    obj.rotation.set(0, 0, 0);
    obj.scale.set(1, 1, 1);
    obj.updateMatrix();
    obj.matrixWorldNeedsUpdate = true;
  }
}

function applyBodyMatrices(
  matrices: Map<string, THREE.Matrix4>,
  containers: THREE.Group[],
): void {
  for (const container of containers) {
    for (const child of container.children) {
      const bId = child.userData?.bodyId as string | undefined;
      const mat = bId ? matrices.get(bId) : undefined;
      if (mat) {
        child.matrixAutoUpdate = false;
        child.matrix.copy(mat);
        child.matrixWorldNeedsUpdate = true;
      } else {
        resetObjectTransform(child);
      }
    }
  }
}

export function usePhysicsViewport({
  displaySolids,
  document,
  solidGroupRef,
  edgeRef,
  curveOutlineRef,
  committedThreadsGroupRef,
  physicsOverlayRef,
  markSceneDirtyRef,
  applyPhysicsTransformRef,
  onPhysicsTransformsRef,
}: UsePhysicsViewportArgs): void {
  const active = usePhysicsStore((s) => s.active);
  const running = usePhysicsStore((s) => s.running);
  const mode = usePhysicsStore((s) => s.mode);
  const pinnedBodyIds = usePhysicsStore((s) => s.pinnedBodyIds);
  const weldGroups = usePhysicsStore((s) => s.weldGroups);
  const weldDraftIds = usePhysicsStore((s) => s.weldDraftIds);
  const motors = usePhysicsStore((s) => s.motors);
  const hoveredBodyId = usePhysicsStore((s) => s.hoveredBodyId);
  const hoveredFloorFace = usePhysicsStore((s) => s.hoveredFloorFace);
  const gravityDir = usePhysicsStore((s) => s.gravityDir);
  const gravityEnabled = usePhysicsStore((s) => s.gravityEnabled);
  const floorEnabled = usePhysicsStore((s) => s.floorEnabled);
  const floorPlane = usePhysicsStore((s) => s.floorPlane);
  const soundEnabled = usePhysicsStore((s) => s.soundEnabled);
  const stressEnabled = usePhysicsStore((s) => s.stressEnabled);
  const frictionOverride = usePhysicsStore((s) => s.frictionOverride);
  const resetNonce = usePhysicsStore((s) => s.resetNonce);
  const shakeNonce = usePhysicsStore((s) => s.shakeNonce);

  const controllerRef = useRef<PhysicsWorldController | null>(null);
  const audioRef = useRef<PhysicsAudioEngine | null>(null);
  const lastMatricesRef = useRef<Map<string, THREE.Matrix4>>(new Map());
  const sceneBoundsRef = useRef(computeSceneBounds([], [0, 0, -1]));
  const lastResetRef = useRef(resetNonce);
  const lastShakeRef = useRef(shakeNonce);
  const displaySolidsLatestRef = useRef(displaySolids);
  const documentLatestRef = useRef(document);
  displaySolidsLatestRef.current = displaySolids;
  documentLatestRef.current = document;

  // Keep Viewport's orbit/silhouette sync from ever snapping moved bodies back to origin!
  applyPhysicsTransformRef.current = () => {
    if (!usePhysicsStore.getState().active) return;
    if (lastMatricesRef.current.size === 0) return;
    applyBodyMatrices(lastMatricesRef.current, [
      solidGroupRef.current,
      edgeRef.current,
      curveOutlineRef.current,
      ...(committedThreadsGroupRef?.current ? [committedThreadsGroupRef.current] : []),
    ]);
  };

  // Stable key of visible body IDs + face counts so orbiting/re-rendering NEVER resets the physics world!
  const solidsTopologyKey = displaySolids
    .filter((s) => document.bodies[s.bodyId]?.visible !== false)
    .map((s) => `${s.bodyId}:${s.faces.length}:${s.faces.reduce((acc, f) => acc + f.positions.length, 0)}`)
    .join('|');
  const weldGroupsKey = JSON.stringify(weldGroups);

  // Build / teardown physics world ONLY when entering/exiting Simulate, changing welds, or actual CAD geometry changes
  useEffect(() => {
    const containers = [
      solidGroupRef.current,
      edgeRef.current,
      curveOutlineRef.current,
      ...(committedThreadsGroupRef?.current ? [committedThreadsGroupRef.current] : []),
    ];
    if (!active) {
      lastMatricesRef.current = new Map();
      for (const c of containers) {
        for (const child of c.children) resetObjectTransform(child);
      }
      onPhysicsTransformsRef?.current?.(undefined);
      physicsOverlayRef.current?.clear();
      setPhysicsRuntimeBridge(null);
      controllerRef.current?.dispose();
      controllerRef.current = null;
      audioRef.current?.dispose();
      audioRef.current = null;
      markSceneDirtyRef.current?.();
      return;
    }

    let cancelled = false;
    const latestDoc = documentLatestRef.current;
    const visibleSolids = displaySolidsLatestRef.current.filter(
      (s) => latestDoc.bodies[s.bodyId]?.visible !== false,
    );

    // Build surface overlay meshes immediately so base-pinning highlights work right away
    physicsOverlayRef.current?.setSolids(visibleSolids);
    lastMatricesRef.current = new Map();

    void ensureRapier()
      .then(() => {
        if (cancelled) return;
        // Read fresh store state AFTER ensureRapier resolves so early base clicks are never lost
        const state = usePhysicsStore.getState();
        const curDoc = documentLatestRef.current;
        const materialByBodyId: Record<string, AppearanceMaterialId | undefined> = {};
        for (const [bId, meta] of Object.entries(curDoc.bodies ?? {})) {
          if (meta?.appearance?.material) materialByBodyId[bId] = meta.appearance.material;
        }

        const bounds = computeSceneBounds(visibleSolids, state.gravityDir);
        sceneBoundsRef.current = bounds;
        const floorNormal: [number, number, number] = [
          -state.gravityDir[0],
          -state.gravityDir[1],
          -state.gravityDir[2],
        ];
        const activeFloor = state.floorEnabled
          ? state.floorPlane
            ? { pointMm: state.floorPlane.pointMm, normal: state.floorPlane.normal }
            : { pointMm: bounds.autoFloorPointMm, normal: floorNormal }
          : null;

        const threadPairs = extractPhysicsThreadPairs(curDoc, visibleSolids);
        const physicsSolids = applyDeferredThreadsToPhysicsSolids(curDoc, visibleSolids);
        const ctrl = new PhysicsWorldController({
          solids: physicsSolids,
          fixedBodyIds: new Set(state.pinnedBodyIds),
          weldGroups: state.weldGroups,
          motors: state.motors,
          materialByBodyId,
          gravityDir: state.gravityDir,
          gravityScale: state.gravityEnabled ? 1 : 0,
          friction: state.frictionOverride,
          threadPairs,
          floorPlane: activeFloor,
        });
        const audio = new PhysicsAudioEngine();
        audio.setMuted(!state.soundEnabled);

        controllerRef.current = ctrl;
        audioRef.current = audio;

        setPhysicsRuntimeBridge({
          startGrab: (bodyId, hitWorldMm) => {
            audio.unlock();
            return ctrl.startGrab(bodyId, hitWorldMm);
          },
          updateGrabTarget: (targetWorldMm) => ctrl.updateGrabTarget(targetWorldMm),
          releaseGrab: () => ctrl.releaseGrab(),
          unlockAudio: () => audio.unlock(),
          getBaseOffsetMm: () => ctrl.getBaseOffsetMm(),
        });

        physicsOverlayRef.current?.updatePinnedHighlights(
          state.pinnedBodyIds,
          state.hoveredBodyId,
          state.mode === 'pin',
          undefined,
          state.weldDraftIds,
          state.mode === 'weld',
          state.mode === 'motor',
        );
        physicsOverlayRef.current?.updateHoveredFloorFace(
          state.mode === 'floor' ? state.hoveredFloorFace : null,
          visibleSolids,
          undefined,
        );
        physicsOverlayRef.current?.updateMotors(state.motors, undefined);
        physicsOverlayRef.current?.updateFloorAndGravity({
          visible: true,
          floorPointMm: activeFloor?.pointMm ?? null,
          floorNormal: activeFloor?.normal ?? floorNormal,
          gravityDir: state.gravityDir,
          gravityEnabled: state.gravityEnabled,
          sceneCenterMm: bounds.centerMm,
          sceneRadiusMm: bounds.radiusMm,
        });
        markSceneDirtyRef.current?.();
      })
      .catch((err) => {
        if (cancelled) return;
        usePhysicsStore.getState().setError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      cancelled = true;
      setPhysicsRuntimeBridge(null);
      controllerRef.current?.dispose();
      controllerRef.current = null;
      audioRef.current?.dispose();
      audioRef.current = null;
      lastMatricesRef.current = new Map();
      for (const c of containers) {
        for (const child of c.children) resetObjectTransform(child);
      }
      physicsOverlayRef.current?.clear();
      markSceneDirtyRef.current?.();
    };
  }, [active, weldGroupsKey, solidsTopologyKey, solidGroupRef, edgeRef, curveOutlineRef, physicsOverlayRef, markSceneDirtyRef]);

  // Lightweight hover / mode highlight update (never touches physics colliders or floor position!)
  useEffect(() => {
    if (!active) return;
    const mats = lastMatricesRef.current.size > 0 ? lastMatricesRef.current : undefined;
    physicsOverlayRef.current?.updatePinnedHighlights(
      pinnedBodyIds,
      hoveredBodyId,
      mode === 'pin',
      mats,
      weldDraftIds,
      mode === 'weld',
      mode === 'motor',
    );
    physicsOverlayRef.current?.updateHoveredFloorFace(
      mode === 'floor' ? hoveredFloorFace : null,
      displaySolidsLatestRef.current,
      mats,
    );
    markSceneDirtyRef.current?.();
  }, [active, mode, pinnedBodyIds, weldDraftIds, hoveredBodyId, hoveredFloorFace, physicsOverlayRef, markSceneDirtyRef]);

  // Sync live physics settings (pinned bodies, gravity, floor, audio mute, stress) without rebuilding colliders
  useEffect(() => {
    if (!active) return;
    const ctrl = controllerRef.current;
    const audio = audioRef.current;
    if (audio) audio.setMuted(!soundEnabled);
    if (!ctrl) {
      markSceneDirtyRef.current?.();
      return;
    }

    const pinnedSet = new Set(pinnedBodyIds);
    for (const s of displaySolids) {
      ctrl.setBodyFixed(s.bodyId, pinnedSet.has(s.bodyId));
    }
    ctrl.setMotors(motors);
    physicsOverlayRef.current?.updateMotors(
      motors,
      lastMatricesRef.current.size > 0 ? lastMatricesRef.current : undefined,
    );
    ctrl.setGravity(gravityDir, gravityEnabled ? 1 : 0);
    ctrl.setFriction(frictionOverride);

    const visibleSolids = displaySolids.filter((s) => document.bodies[s.bodyId]?.visible !== false);
    const bounds = computeSceneBounds(visibleSolids, gravityDir);
    sceneBoundsRef.current = bounds;
    const floorNormal: [number, number, number] = [-gravityDir[0], -gravityDir[1], -gravityDir[2]];
    const activeFloor = floorEnabled
      ? floorPlane
        ? { pointMm: floorPlane.pointMm, normal: floorPlane.normal }
        : { pointMm: bounds.autoFloorPointMm, normal: floorNormal }
      : null;

    ctrl.setFloorPlane(activeFloor?.pointMm ?? null, activeFloor?.normal);

    physicsOverlayRef.current?.updateFloorAndGravity({
      visible: true,
      floorPointMm: ctrl.getCurrentFloorPointMm() ?? activeFloor?.pointMm ?? null,
      floorNormal: activeFloor?.normal ?? floorNormal,
      gravityDir,
      gravityEnabled,
      sceneCenterMm: bounds.centerMm,
      sceneRadiusMm: bounds.radiusMm,
    });
    if (!stressEnabled) {
      physicsOverlayRef.current?.updateSurfaceStress([], lastMatricesRef.current, false, bounds.radiusMm);
    }
    markSceneDirtyRef.current?.();
  }, [
    active,
    pinnedBodyIds,
    motors,
    gravityDir,
    gravityEnabled,
    floorEnabled,
    floorPlane,
    soundEnabled,
    stressEnabled,
    frictionOverride,
    displaySolids,
    document,
    physicsOverlayRef,
    markSceneDirtyRef,
  ]);

  // Handle Reset button
  useEffect(() => {
    if (resetNonce === lastResetRef.current) return;
    lastResetRef.current = resetNonce;
    audioRef.current?.silence();
    const ctrl = controllerRef.current;
    if (!active || !ctrl) return;
    ctrl.reset();
    lastMatricesRef.current = new Map();
    const containers = [
      solidGroupRef.current,
      edgeRef.current,
      curveOutlineRef.current,
      ...(committedThreadsGroupRef?.current ? [committedThreadsGroupRef.current] : []),
    ];
    for (const c of containers) {
      for (const child of c.children) resetObjectTransform(child);
    }
    onPhysicsTransformsRef?.current?.(undefined);
    const state = usePhysicsStore.getState();
    const bounds = sceneBoundsRef.current;
    const floorNormal: [number, number, number] = [
      -state.gravityDir[0],
      -state.gravityDir[1],
      -state.gravityDir[2],
    ];
    const activeFloor = state.floorEnabled
      ? state.floorPlane
        ? { pointMm: state.floorPlane.pointMm, normal: state.floorPlane.normal }
        : { pointMm: bounds.autoFloorPointMm, normal: floorNormal }
      : null;
    physicsOverlayRef.current?.updateFloorAndGravity({
      visible: true,
      floorPointMm: activeFloor?.pointMm ?? null,
      floorNormal: activeFloor?.normal ?? floorNormal,
      gravityDir: state.gravityDir,
      gravityEnabled: state.gravityEnabled,
      sceneCenterMm: bounds.centerMm,
      sceneRadiusMm: bounds.radiusMm,
    });
    physicsOverlayRef.current?.updatePinnedHighlights(state.pinnedBodyIds, state.hoveredBodyId, state.mode === 'pin');
    physicsOverlayRef.current?.updateMotors(state.motors, undefined);
    physicsOverlayRef.current?.updateSurfaceStress([], lastMatricesRef.current, false, sceneBoundsRef.current.radiusMm);
    physicsOverlayRef.current?.updateGrabLine(null, false, sceneBoundsRef.current.radiusMm);
    usePhysicsStore.getState().setTelemetry(0, false, 0);
    markSceneDirtyRef.current?.();
  }, [resetNonce, active, solidGroupRef, edgeRef, curveOutlineRef, physicsOverlayRef, markSceneDirtyRef]);

  // Handle Shake button
  useEffect(() => {
    if (shakeNonce === lastShakeRef.current) return;
    lastShakeRef.current = shakeNonce;
    const ctrl = controllerRef.current;
    if (!active || !ctrl) return;
    ctrl.shake(150);
  }, [shakeNonce, active]);

  // 60/120Hz live simulation loop while running
  useEffect(() => {
    if (!active || !running) {
      audioRef.current?.silence();
      return;
    }
    let rafId = 0;
    let lastTime = performance.now();

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const dt = Math.min(Math.max((now - lastTime) / 1000, 1 / 240), 1 / 30);
      lastTime = now;

      const ctrl = controllerRef.current;
      if (!ctrl) return;

      const out = ctrl.step(dt);
      lastMatricesRef.current = out.matrices;
      applyBodyMatrices(out.matrices, [
        solidGroupRef.current,
        edgeRef.current,
        curveOutlineRef.current,
        ...(committedThreadsGroupRef?.current ? [committedThreadsGroupRef.current] : []),
      ]);
      onPhysicsTransformsRef?.current?.(out.matrices);

      const state = usePhysicsStore.getState();
      const radiusMm = sceneBoundsRef.current.radiusMm;
      physicsOverlayRef.current?.updatePinnedHighlights(
        state.pinnedBodyIds,
        state.hoveredBodyId,
        state.mode === 'pin',
        out.matrices,
        state.weldDraftIds,
        state.mode === 'weld',
        state.mode === 'motor',
      );
      physicsOverlayRef.current?.updateHoveredFloorFace(
        state.mode === 'floor' ? state.hoveredFloorFace : null,
        displaySolidsLatestRef.current,
        out.matrices,
      );
      physicsOverlayRef.current?.updateMotors(state.motors, out.matrices);
      physicsOverlayRef.current?.updateSurfaceStress(
        out.hotspots,
        out.matrices,
        state.stressEnabled,
        radiusMm,
      );
      physicsOverlayRef.current?.updateGrabLine(out.grabLineMm, out.isBinding, radiusMm);
      if (out.floorPointMm && state.floorEnabled) {
        const floorNormal: [number, number, number] = state.floorPlane
          ? state.floorPlane.normal
          : [-state.gravityDir[0], -state.gravityDir[1], -state.gravityDir[2]];
        physicsOverlayRef.current?.updateFloorAndGravity({
          visible: true,
          floorPointMm: out.floorPointMm,
          floorNormal,
          gravityDir: state.gravityDir,
          gravityEnabled: state.gravityEnabled,
          sceneCenterMm: sceneBoundsRef.current.centerMm,
          sceneRadiusMm: radiusMm,
        });
      }
      audioRef.current?.processEvents(out.impacts, out.frictions);
      state.setTelemetry(out.maxStress, out.isBinding, out.hotspots.length);
      markSceneDirtyRef.current?.();
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [active, running, solidGroupRef, edgeRef, curveOutlineRef, physicsOverlayRef, markSceneDirtyRef]);
}
