import { create } from 'zustand';
import '../core/commands/coreCommands';
import { useDocumentStore } from '../core/commands/store';
import { type ExpressionInput, asExprString, parameterContext, toLengthExpression, userLengthMm } from '../core/expressions/parameters';
import { FeatureNode, type Ref } from '../core/document/types';
import { beginFeatureEditHold, resumeFeatureTip, rollBeforeFeature } from '../core/commands/featureEdit';
import { useKernelStore } from '../kernel/client';
import { runAcceptedCommand } from '../kernel/commitGate';
import { signatureFromOrigin, topoFaceRef, type TopoRef } from '../core/naming/topoRef';
import { pickedFacesOf, useSelectionStore, type PickedFace } from '../session/selection';
import { activateTool, deactivateTool, registerToolSession } from '../session/toolCoordinator';
import { lastSolidBodyId } from './extrude';
import './shell';
import type { ShellFaceRef } from './shell';
import { shellPreviewDocument } from './shellPreview';

type Vec3 = [number, number, number];

export interface ShellOpening {
  bodyId: string;
  faceName: string;
  origin: Vec3;
  normal: Vec3;
  ref: ShellFaceRef;
}

export interface ShellAnchor {
  origin: Vec3;
  direction: Vec3;
  travel: number;
}

export type ShellTarget = 'face' | 'body';

interface ShellSession {
  active: boolean;
  editingId: string | null;
  /** Face picks openings. Body shells the solid closed. */
  target: ShellTarget;
  thickness: string;
  thicknessTyped: boolean;
  bodyId: string | null;
  openings: ShellOpening[];
  anchor: ShellAnchor | null;
  /** Body mode hovers the whole solid. Face mode leaves this empty. */
  hoveredBodyId: string | null;
  /** Snap 3D arrow drags to exact multiples of the assigned printer's extrusion line width. */
  wallSnap: boolean;
  error: string | null;

  open: () => void;
  edit: (feature: FeatureNode) => void;
  close: () => void;
  setTarget: (target: ShellTarget) => void;
  setThickness: (thickness: string, source?: 'drag' | 'type') => void;
  setWallSnap: (on: boolean) => void;
  armThickness: () => void;
  toggleOpening: (face: PickedFace) => void;
  selectBody: (bodyId: string) => void;
  setHoveredBody: (bodyId: string | null) => void;
  clearOpenings: () => void;
  commit: () => void;
  syncPreview: () => void;
}

function soleBodyId(): string | null {
  const solids = useKernelStore.getState().solids.filter((solid) => solid.bodyId);
  if (solids.length > 1) return null;
  if (solids.length === 1) return solids[0].bodyId;
  return lastSolidBodyId(useDocumentStore.getState().document);
}

function openingFromFace(face: PickedFace): ShellOpening {
  return {
    bodyId: face.bodyId,
    faceName: face.faceName,
    origin: [face.origin[0], face.origin[1], face.origin[2]],
    normal: [face.normal[0], face.normal[1], face.normal[2]],
    ref: face.ref ?? topoFaceRef(face.bodyId, face.faceName, signatureFromOrigin(face.origin)),
  };
}

function openingFromRef(ref: TopoRef): ShellOpening {
  const frame = ref.signature.frame;
  let normal: Vec3 = [0, 0, 1];
  if (frame.length >= 6) {
    const len = Math.hypot(frame[3], frame[4], frame[5]);
    if (len > 1e-8) normal = [frame[3] / len, frame[4] / len, frame[5] / len];
  }
  return {
    bodyId: ref.body,
    faceName: ref.name,
    origin: [ref.signature.centroid[0], ref.signature.centroid[1], ref.signature.centroid[2]],
    normal,
    ref,
  };
}

function openingsOf(feature: FeatureNode): ShellOpening[] {
  const raw = feature.refs.openings;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.filter((ref): ref is TopoRef => !!ref && ref.kind === 'topo').map(openingFromRef);
}


function unitOr(v: Vec3, fallback: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len < 1e-8) return fallback;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function quantizeKey(x: number, y: number, z: number): string {
  return `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
}

function undirectedEdgeKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function pointToSegmentDistSq(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub3(b, a);
  const lenSq = dot3(ab, ab);
  if (lenSq < 1e-12) {
    const d = sub3(p, a);
    return dot3(d, d);
  }
  const t = Math.max(0, Math.min(1, dot3(sub3(p, a), ab) / lenSq));
  const dx = p[0] - (a[0] + ab[0] * t);
  const dy = p[1] - (a[1] + ab[1] * t);
  const dz = p[2] - (a[2] + ab[2] * t);
  return dx * dx + dy * dy + dz * dz;
}

interface BoundaryEdge {
  ka: string;
  kb: string;
  a: Vec3;
  b: Vec3;
  inward: Vec3;
  dir: Vec3;
  length: number;
}

function collectFaceUndirectedEdges(positions: Float32Array, indices: Uint32Array): Set<string> {
  const keys = new Set<string>();
  const vertKey = (idx: number) =>
    quantizeKey(positions[idx * 3]!, positions[idx * 3 + 1]!, positions[idx * 3 + 2]!);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const k0 = vertKey(indices[i]!);
    const k1 = vertKey(indices[i + 1]!);
    const k2 = vertKey(indices[i + 2]!);
    if (k0 === k1 || k1 === k2 || k2 === k0) continue;
    keys.add(undirectedEdgeKey(k0, k1));
    keys.add(undirectedEdgeKey(k1, k2));
    keys.add(undirectedEdgeKey(k2, k0));
  }
  return keys;
}

/**
 * Finds an outer boundary rim edge on `opening` and returns its outer midpoint (`origin`)
 * and the unit vector lying on the face perpendicular to that edge pointing inward (`direction`).
 * When `travel = thickness`, the arrow tail sits on the inner rim edge (`origin + thickness * direction`)
 * and points inward in the direction wall thickness increases.
 */
function computeOpeningEdgeAnchor(
  bodyId: string,
  opening: ShellOpening,
  otherOpenings: ShellOpening[],
): { origin: Vec3; direction: Vec3 } | null {
  const solid = useKernelStore.getState().solids.find((item) => item.bodyId === bodyId);
  const face = solid?.faces.find((item) => item.faceName === opening.faceName);
  if (!solid || !face || face.indices.length < 3 || face.positions.length < 9) return null;

  const { positions, indices } = face;
  const vertPos = (idx: number): Vec3 => [
    positions[idx * 3]!,
    positions[idx * 3 + 1]!,
    positions[idx * 3 + 2]!,
  ];

  const edgeCounts = new Map<string, { count: number; ka: string; kb: string; a: Vec3; b: Vec3; c: Vec3 }>();
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const p0 = vertPos(indices[i]!);
    const p1 = vertPos(indices[i + 1]!);
    const p2 = vertPos(indices[i + 2]!);
    const k0 = quantizeKey(p0[0], p0[1], p0[2]);
    const k1 = quantizeKey(p1[0], p1[1], p1[2]);
    const k2 = quantizeKey(p2[0], p2[1], p2[2]);
    if (k0 === k1 || k1 === k2 || k2 === k0) continue;
    const areaCross = cross3(sub3(p1, p0), sub3(p2, p0));
    if (dot3(areaCross, areaCross) < 1e-12) continue;

    const triEdges: Array<[string, string, Vec3, Vec3, Vec3]> = [
      [k0, k1, p0, p1, p2],
      [k1, k2, p1, p2, p0],
      [k2, k0, p2, p0, p1],
    ];
    for (const [ka, kb, a, b, c] of triEdges) {
      const uKey = undirectedEdgeKey(ka, kb);
      const existing = edgeCounts.get(uKey);
      if (existing) existing.count += 1;
      else edgeCounts.set(uKey, { count: 1, ka, kb, a, b, c });
    }
  }

  let rawBoundary: BoundaryEdge[] = [];
  for (const entry of edgeCounts.values()) {
    if (entry.count !== 1) continue;
    const ab = sub3(entry.b, entry.a);
    const length = Math.hypot(ab[0], ab[1], ab[2]);
    if (length < 1e-6) continue;
    const dir: Vec3 = [ab[0] / length, ab[1] / length, ab[2] / length];
    const triNormal = unitOr(cross3(ab, sub3(entry.c, entry.a)), opening.normal);
    let inward = unitOr(cross3(triNormal, dir), [0, 0, 0]);
    if (dot3(inward, inward) < 1e-8) continue;
    const mid: Vec3 = [
      (entry.a[0] + entry.b[0]) * 0.5,
      (entry.a[1] + entry.b[1]) * 0.5,
      (entry.a[2] + entry.b[2]) * 0.5,
    ];
    if (dot3(inward, sub3(entry.c, mid)) < 0) {
      inward = [-inward[0], -inward[1], -inward[2]];
    }
    rawBoundary.push({ ka: entry.ka, kb: entry.kb, a: entry.a, b: entry.b, inward, dir, length });
  }
  if (rawBoundary.length === 0) return null;

  // Exclude boundary edges shared with other selected opening faces (no rim wall exists there).
  if (otherOpenings.length > 0) {
    const otherNames = new Set(otherOpenings.map((o) => o.faceName));
    const sharedEdges = new Set<string>();
    for (const otherFace of solid.faces) {
      if (!otherNames.has(otherFace.faceName)) continue;
      for (const key of collectFaceUndirectedEdges(otherFace.positions, otherFace.indices)) {
        sharedEdges.add(key);
      }
    }
    const walled = rawBoundary.filter((e) => !sharedEdges.has(undirectedEdgeKey(e.ka, e.kb)));
    if (walled.length > 0) rawBoundary = walled;
  }

  // Trace connected boundary chains/loops and select the longest one (outer boundary, ignoring small holes).
  const adj = new Map<string, number[]>();
  const addAdj = (k: string, idx: number) => {
    const list = adj.get(k);
    if (list) list.push(idx);
    else adj.set(k, [idx]);
  };
  for (let i = 0; i < rawBoundary.length; i++) {
    addAdj(rawBoundary[i]!.ka, i);
    addAdj(rawBoundary[i]!.kb, i);
  }

  const visited = new Uint8Array(rawBoundary.length);
  const orientEdge = (edge: BoundaryEdge, fromKey: string): BoundaryEdge => {
    if (edge.ka === fromKey) return edge;
    return {
      ka: edge.kb,
      kb: edge.ka,
      a: edge.b,
      b: edge.a,
      inward: edge.inward,
      dir: [-edge.dir[0], -edge.dir[1], -edge.dir[2]],
      length: edge.length,
    };
  };

  let bestChain: BoundaryEdge[] = [];
  let bestChainLen = -1;

  for (let i = 0; i < rawBoundary.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const seed = rawBoundary[i]!;
    const forward: BoundaryEdge[] = [seed];
    let curKey = seed.kb;
    while (true) {
      const nextIdx = (adj.get(curKey) ?? []).find((idx) => !visited[idx]);
      if (nextIdx === undefined) break;
      visited[nextIdx] = 1;
      const oriented = orientEdge(rawBoundary[nextIdx]!, curKey);
      forward.push(oriented);
      curKey = oriented.kb;
    }
    const backward: BoundaryEdge[] = [];
    curKey = seed.ka;
    while (true) {
      const prevIdx = (adj.get(curKey) ?? []).find((idx) => !visited[idx]);
      if (prevIdx === undefined) break;
      visited[prevIdx] = 1;
      const oriented = orientEdge(rawBoundary[prevIdx]!, curKey);
      // Reverse so it feeds into curKey.
      backward.push({
        ka: oriented.kb,
        kb: oriented.ka,
        a: oriented.b,
        b: oriented.a,
        inward: oriented.inward,
        dir: [-oriented.dir[0], -oriented.dir[1], -oriented.dir[2]],
        length: oriented.length,
      });
      curKey = oriented.kb;
    }
    backward.reverse();
    const chain = [...backward, ...forward];
    const chainLen = chain.reduce((sum, e) => sum + e.length, 0);
    if (chainLen > bestChainLen) {
      bestChainLen = chainLen;
      bestChain = chain;
    }
  }

  if (bestChain.length === 0) return null;

  // Merge consecutive collinear boundary segments so subdivided straight sides become one clean edge.
  interface MergedSegment {
    ka: string;
    kb: string;
    a: Vec3;
    b: Vec3;
    dir: Vec3;
    inwardSum: Vec3;
    length: number;
  }
  const merged: MergedSegment[] = [];
  for (const seg of bestChain) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.kb === seg.ka &&
      dot3(prev.dir, seg.dir) > 0.9986 &&
      dot3(unitOr(prev.inwardSum, seg.inward), seg.inward) > 0.99
    ) {
      prev.kb = seg.kb;
      prev.b = seg.b;
      prev.length += seg.length;
      prev.inwardSum = [
        prev.inwardSum[0] + seg.inward[0] * seg.length,
        prev.inwardSum[1] + seg.inward[1] * seg.length,
        prev.inwardSum[2] + seg.inward[2] * seg.length,
      ];
    } else {
      merged.push({
        ka: seg.ka,
        kb: seg.kb,
        a: seg.a,
        b: seg.b,
        dir: seg.dir,
        inwardSum: [seg.inward[0] * seg.length, seg.inward[1] * seg.length, seg.inward[2] * seg.length],
        length: seg.length,
      });
    }
  }
  // Wrap-around merge for closed loops where first and last segments are collinear.
  if (merged.length > 1) {
    const first = merged[0]!;
    const last = merged[merged.length - 1]!;
    if (
      last.kb === first.ka &&
      dot3(last.dir, first.dir) > 0.9986 &&
      dot3(unitOr(last.inwardSum, [0, 0, 1]), unitOr(first.inwardSum, [0, 0, 1])) > 0.99
    ) {
      first.ka = last.ka;
      first.a = last.a;
      first.length += last.length;
      first.inwardSum = [
        first.inwardSum[0] + last.inwardSum[0],
        first.inwardSum[1] + last.inwardSum[1],
        first.inwardSum[2] + last.inwardSum[2],
      ];
      merged.pop();
    }
  }

  // Prefer substantial edges (skip tiny corner fillet chords when long straight sides exist),
  // then pick the segment nearest the clicked point with a deterministic length/coordinate tie-break.
  const maxLen = merged.reduce((m, s) => Math.max(m, s.length), 0);
  const candidates = merged.filter((s) => s.length >= maxLen * 0.25);
  const pool = candidates.length > 0 ? candidates : merged;

  let chosen = pool[0]!;
  let bestDistSq = pointToSegmentDistSq(opening.origin, chosen.a, chosen.b);
  for (let i = 1; i < pool.length; i++) {
    const cand = pool[i]!;
    const dSq = pointToSegmentDistSq(opening.origin, cand.a, cand.b);
    if (dSq < bestDistSq - 1e-4) {
      bestDistSq = dSq;
      chosen = cand;
    } else if (Math.abs(dSq - bestDistSq) <= 1e-4 && cand.length > chosen.length + 1e-4) {
      chosen = cand;
    }
  }

  const origin: Vec3 = [
    (chosen.a[0] + chosen.b[0]) * 0.5,
    (chosen.a[1] + chosen.b[1]) * 0.5,
    (chosen.a[2] + chosen.b[2]) * 0.5,
  ];
  const direction = unitOr(chosen.inwardSum, [0, 0, -1]);
  return { origin, direction };
}

function anchorsEqual(a: ShellAnchor | null, b: ShellAnchor | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.travel - b.travel) < 1e-6 &&
    Math.abs(a.origin[0] - b.origin[0]) < 1e-6 &&
    Math.abs(a.origin[1] - b.origin[1]) < 1e-6 &&
    Math.abs(a.origin[2] - b.origin[2]) < 1e-6 &&
    Math.abs(a.direction[0] - b.direction[0]) < 1e-6 &&
    Math.abs(a.direction[1] - b.direction[1]) < 1e-6 &&
    Math.abs(a.direction[2] - b.direction[2]) < 1e-6
  );
}

function computeAnchor(state: {
  active: boolean;
  target: ShellTarget;
  bodyId: string | null;
  openings: ShellOpening[];
  thickness: string;
}): ShellAnchor | null {
  if (!state.active || !state.bodyId) return null;
  if (state.target === 'face' && state.openings.length === 0) return null;
  const opening = state.openings[0];
  let origin: Vec3 = [0, 0, 0];
  let direction: Vec3 = [0, 0, -1];
  if (opening) {
    const edgeAnchor = computeOpeningEdgeAnchor(state.bodyId, opening, state.openings.slice(1));
    if (edgeAnchor) {
      origin = edgeAnchor.origin;
      direction = edgeAnchor.direction;
    } else {
      origin = opening.origin;
      const outward = unitOr(opening.normal, [0, 0, 1]);
      direction = [-outward[0], -outward[1], -outward[2]];
    }
  } else {
    const solid = useKernelStore.getState().solids.find((item) => item.bodyId === state.bodyId);
    const face = solid?.faces.find((item) => item.signature);
    if (face?.signature) {
      origin = [face.signature.centroid[0], face.signature.centroid[1], face.signature.centroid[2]];
      const frame = face.signature.frame;
      if (frame.length >= 6) {
        const outward = unitOr([frame[3], frame[4], frame[5]], [0, 0, 1]);
        direction = [-outward[0], -outward[1], -outward[2]];
      }
    }
  }
  let travel = 0;
  try {
    travel = userLengthMm(state.thickness || '0', parameterContext(useDocumentStore.getState().document));
  } catch {
    travel = 0;
  }
  return { origin, direction, travel: Math.max(travel, 0) };
}

export const useShellStore = create<ShellSession>((set, get) => ({
  active: false,
  editingId: null,
  target: 'face',
  thickness: '2',
  thicknessTyped: false,
  bodyId: null,
  openings: [],
  anchor: null,
  hoveredBodyId: null,
  wallSnap: false,
  error: null,

  open: () => {
    if (get().editingId) get().close();
    else if (get().active) return;
    activateTool('shell', 'Solid');
    const picked = pickedFacesOf(useSelectionStore.getState().items).map(openingFromFace);
    const bodyFromPick = picked[0]?.bodyId ?? null;
    const openings = bodyFromPick ? picked.filter((opening) => opening.bodyId === bodyFromPick) : [];
    const bodyId = bodyFromPick;
    const next = {
      active: true,
      editingId: null as string | null,
      target: 'face' as const,
      thickness: '2',
      thicknessTyped: false,
      bodyId,
      openings,
      error: null as string | null,
    };
    set({ ...next, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  edit: (feature) => {
    if (feature.type !== 'solid.shell') return;
    activateTool('shell', 'Solid');
    const openings = openingsOf(feature);
    const bodyId = typeof feature.params.body === 'string' ? feature.params.body : openings[0]?.bodyId ?? null;
    const target: ShellTarget = openings.length === 0 ? 'body' : 'face';
    const thickness = asExprString((feature.params.thickness as ExpressionInput | undefined) ?? '2');
    set({ active: false, editingId: feature.id });
    const { atTip, held } = beginFeatureEditHold(feature.id);
    if (!rollBeforeFeature(feature.id)) {
      useKernelStore.getState().clearPreview();
      deactivateTool('shell');
      set({ active: false, editingId: null, target: 'face', openings: [], bodyId: null, anchor: null, hoveredBodyId: null, error: null });
      resumeFeatureTip();
      return;
    }
    const next = {
      active: true,
      editingId: feature.id,
      target,
      thickness,
      thicknessTyped: false,
      bodyId,
      openings,
      error: null as string | null,
    };
    set({ ...next, anchor: computeAnchor(next) });
    if (!(held && atTip)) get().syncPreview();
  },

  close: () => {
    const editing = get().editingId;
    deactivateTool('shell');
    if (editing) resumeFeatureTip();
    if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    set({ active: false, editingId: null, target: 'face', openings: [], bodyId: null, anchor: null, hoveredBodyId: null, error: null });
  },

  setTarget: (target) => {
    const state = get();
    const openings = target === 'body' ? [] : state.openings;
    const bodyId = target === 'body' ? (state.bodyId ?? soleBodyId()) : (openings[0]?.bodyId ?? null);
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = { ...state, target, openings, bodyId, error: null as string | null };
    set({
      target,
      openings,
      bodyId,
      error: null,
      hoveredBodyId: target === 'body' ? state.hoveredBodyId : null,
      anchor: computeAnchor(next),
    });
    get().syncPreview();
  },

  armThickness: () => set({ thicknessTyped: false }),

  setThickness: (thickness, source = 'drag') => {
    if (source === 'drag' && get().thicknessTyped) return;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = { ...get(), thickness, thicknessTyped: source === 'type', error: null as string | null };
    set({ thickness, thicknessTyped: source === 'type', error: null, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  setWallSnap: (wallSnap) => {
    set({ wallSnap });
  },

  toggleOpening: (face) => {
    const state = get();
    if (state.target === 'body') {
      get().selectBody(face.bodyId);
      return;
    }
    const opening = openingFromFace(face);
    const sameBody = state.openings.length === 0 || state.openings[0].bodyId === opening.bodyId;
    const current = sameBody ? state.openings : [];
    const index = current.findIndex((item) => item.bodyId === opening.bodyId && item.faceName === opening.faceName);
    const openings = index >= 0 ? current.filter((_, i) => i !== index) : [...current, opening];
    const bodyId = openings[0]?.bodyId ?? null;
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = { ...state, openings, bodyId, error: null as string | null };
    set({ openings, bodyId, error: null, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  selectBody: (bodyId) => {
    const state = get();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const next = { ...state, target: 'body' as const, bodyId, openings: [] as ShellOpening[], error: null as string | null };
    set({ target: 'body', bodyId, openings: [], error: null, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  setHoveredBody: (hoveredBodyId) => {
    if (get().hoveredBodyId === hoveredBodyId) return;
    set({ hoveredBodyId });
  },

  clearOpenings: () => {
    const state = get();
    if (useKernelStore.getState().commitError !== null) useKernelStore.setState({ commitError: null });
    const bodyId = state.target === 'body' ? state.bodyId : null;
    const next = { ...state, openings: [] as ShellOpening[], bodyId, error: null as string | null };
    set({ openings: [], bodyId, error: null, anchor: computeAnchor(next) });
    get().syncPreview();
  },

  syncPreview: () => {
    const { active, target, thickness, openings, bodyId } = get();
    if (!active || !bodyId || (target === 'face' && openings.length === 0)) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    let mm = 0;
    try {
      mm = userLengthMm(thickness || '0', ctx);
    } catch {
      mm = 0;
    }
    if (!(mm > 0)) {
      if (!useKernelStore.getState().previewCommitHeld) useKernelStore.getState().clearPreview();
      return;
    }
    useKernelStore.getState().regeneratePreview(
      shellPreviewDocument(doc, {
        thickness: toLengthExpression(thickness, ctx).expr,
        body: bodyId,
        openings: openings.map((opening) => opening.ref),
      }),
    );
  },

  commit: () => {
    const state = get();
    if (state.target === 'face' && state.openings.length === 0) {
      set({ error: 'Select a face to open.' });
      return;
    }
    if (!state.bodyId) {
      set({ error: 'Select a solid.' });
      return;
    }
    const doc = useDocumentStore.getState().document;
    const ctx = parameterContext(doc);
    try {
      const mm = userLengthMm(state.thickness || '0', ctx);
      if (!(mm > 0)) {
        set({ error: 'Shell thickness must be greater than zero.' });
        return;
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const thicknessExpr = toLengthExpression(state.thickness, ctx);
    const thickness = thicknessExpr.expr;
    const body = state.bodyId;
    const openings = state.openings.map((opening) => opening.ref);
    const editingId = state.editingId;
    const cmd = editingId
      ? {
          type: 'feature.update' as const,
          version: 1,
          params: {
            id: editingId,
            params: { thickness: thicknessExpr, body },
            refs: { openings } as Record<string, Ref | Ref[]>,
          },
          meta: { source: 'ui' as const, label: 'Edit Shell' },
        }
      : {
          type: 'solid.shell' as const,
          version: 1,
          params: { thickness, body, openings },
          meta: { source: 'ui' as const, label: 'Shell' },
        };

    runAcceptedCommand(cmd, () => {
      useKernelStore.getState().holdPreview();
      deactivateTool('shell');
      set({ active: false, editingId: null, target: 'face', openings: [], bodyId: null, anchor: null, hoveredBodyId: null, error: null });
      try {
        useDocumentStore.getState().dispatch(cmd);
        if (editingId) resumeFeatureTip();
      } catch (err) {
        useKernelStore.setState({ previewCommitHeld: false });
        activateTool('shell', 'Solid');
        set({
          active: true,
          editingId,
          target: state.target,
          thickness: state.thickness,
          thicknessTyped: state.thicknessTyped,
          bodyId: state.bodyId,
          openings: state.openings,
          anchor: state.anchor,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, (message) => set({ error: message }));
  },
}));

registerToolSession({
  id: 'shell',
  section: 'Solid',
  isActive: () => useShellStore.getState().active || !!useShellStore.getState().editingId,
  close: () => useShellStore.getState().close(),
});

// Recompute the rim-edge anchor whenever base solids arrive (e.g. after edit() rolls back).
useKernelStore.subscribe((state, prev) => {
  if (state.solids === prev.solids) return;
  const shell = useShellStore.getState();
  if (!shell.active || !shell.bodyId) return;
  const nextAnchor = computeAnchor(shell);
  if (!anchorsEqual(shell.anchor, nextAnchor)) {
    useShellStore.setState({ anchor: nextAnchor });
  }
});
