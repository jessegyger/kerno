import { useEffect } from 'react';
import type * as THREE from 'three';
import type { TessellatedSolid } from '../kernel/client';
import type { StressViewportOverlay } from '../viewport/stressOverlay';
import { STRESS_MATERIAL_BY_ID } from './stressMaterials';
import { resolveStressLoadDir, useStressAnalysisStore } from './stressSession';

interface UseStressViewportArgs {
  displaySolids: TessellatedSolid[];
  solidGroupRef: React.RefObject<THREE.Group>;
  edgeRef: React.RefObject<THREE.Group>;
  curveOutlineRef: React.RefObject<THREE.Group>;
  stressOverlayRef: React.RefObject<StressViewportOverlay | null>;
  markSceneDirtyRef: React.RefObject<(() => void) | null>;
}

function setBodyContainersVisible(
  bodyId: string | null,
  visible: boolean,
  containers: THREE.Group[],
): void {
  if (!bodyId) return;
  for (const container of containers) {
    for (const child of container.children) {
      if (child.userData?.bodyId === bodyId) {
        child.visible = visible;
      }
    }
  }
}

export function useStressViewport({
  displaySolids,
  solidGroupRef,
  edgeRef,
  curveOutlineRef,
  stressOverlayRef,
  markSceneDirtyRef,
}: UseStressViewportArgs): void {
  const active = useStressAnalysisStore((s) => s.active);
  const bodyId = useStressAnalysisStore((s) => s.bodyId);
  const fixedFaces = useStressAnalysisStore((s) => s.fixedFaces);
  const loadFaces = useStressAnalysisStore((s) => s.loadFaces);
  const hoveredFace = useStressAnalysisStore((s) => s.hoveredFace);
  const materialId = useStressAnalysisStore((s) => s.materialId);
  const buildUp = useStressAnalysisStore((s) => s.buildUp);
  const loadDirMode = useStressAnalysisStore((s) => s.loadDirMode);
  const loadFlipped = useStressAnalysisStore((s) => s.loadFlipped);
  const result = useStressAnalysisStore((s) => s.result);
  const resultBodyId = useStressAnalysisStore((s) => s.resultBodyId);
  const resultPositions = useStressAnalysisStore((s) => s.resultPositions);
  const resultIndices = useStressAnalysisStore((s) => s.resultIndices);
  const animating = useStressAnalysisStore((s) => s.animating);
  const deformScale = useStressAnalysisStore((s) => s.deformScale);

  // Sync face picks, load arrows, and 3D-print build plate preview
  useEffect(() => {
    const overlay = stressOverlayRef.current;
    if (!overlay) return;
    if (!active) {
      overlay.clear();
      markSceneDirtyRef.current?.();
      return;
    }
    const solid = bodyId ? displaySolids.find((s) => s.bodyId === bodyId) ?? null : null;
    const mat = STRESS_MATERIAL_BY_ID[materialId];
    const loadDir = resolveStressLoadDir(loadFaces, loadDirMode, loadFlipped);
    overlay.updateSelection({
      solid,
      fixedFaces,
      loadFaces,
      hoveredFace,
      loadDir,
      showBuildPlate: Boolean(mat?.is3dPrinted),
      buildUp,
      hideFaceTints: Boolean(result),
    });
    markSceneDirtyRef.current?.();
  }, [
    active,
    bodyId,
    displaySolids,
    fixedFaces,
    loadFaces,
    hoveredFace,
    materialId,
    buildUp,
    loadDirMode,
    loadFlipped,
    result,
    stressOverlayRef,
    markSceneDirtyRef,
  ]);

  // Mount deformed stress heatmap mesh & temporarily hide rigid source body while viewing results
  useEffect(() => {
    const overlay = stressOverlayRef.current;
    const containers = [solidGroupRef.current, edgeRef.current, curveOutlineRef.current];
    if (!overlay) return;
    if (!active || !result || !resultPositions || !resultIndices || !resultBodyId) {
      overlay.setResult(null, null, null);
      markSceneDirtyRef.current?.();
      return;
    }

    overlay.setResult(resultPositions, resultIndices, result);
    overlay.updateFlexFrame(1, deformScale);
    setBodyContainersVisible(resultBodyId, false, containers);
    markSceneDirtyRef.current?.();

    return () => {
      setBodyContainersVisible(resultBodyId, true, containers);
      overlay.setResult(null, null, null);
      markSceneDirtyRef.current?.();
    };
  }, [
    active,
    result,
    resultBodyId,
    resultPositions,
    resultIndices,
    solidGroupRef,
    edgeRef,
    curveOutlineRef,
    stressOverlayRef,
    markSceneDirtyRef,
  ]);

  // Smooth 60fps sinusoidal flex animation (or static full deflection when paused)
  useEffect(() => {
    const overlay = stressOverlayRef.current;
    if (!active || !result || !overlay) return;
    if (!animating) {
      overlay.updateFlexFrame(1, deformScale);
      markSceneDirtyRef.current?.();
      return;
    }
    let rafId = 0;
    const startMs = performance.now();
    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      const t = (now - startMs) / 1000;
      // Smooth 0 -> 1 -> 0 snap-flex oscillation (period ~2.2s)
      const s = Math.sin(t * 1.45);
      const phase01 = s * s;
      overlay.updateFlexFrame(phase01, deformScale);
      markSceneDirtyRef.current?.();
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [active, result, animating, deformScale, stressOverlayRef, markSceneDirtyRef]);
}
