/**
 * Interactive 2D SVG Vector Cleanup Editor for the Assets Page.
 * Supports zoom/pan, node dragging with endpoint snapping, adding lines & Catmull-Rom splines/curves,
 * deleting segments, open-endpoint visualization for closing loops, and full undo/redo.
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import {
  Hand,
  Magnet,
  Maximize2,
  MousePointer,
  PenLine,
  Redo2,
  Spline,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  deletePolylineSegment,
  deletePolylineSegmentsBatch,
  sampleCatmullRomCurve,
  weldOpenPolylines,
  type SvgPolyline,
  type Vec2,
} from '../core/io/svgImport';
import { useT } from '../i18n';
import { cssVar } from './theme';

export type VectorTool = 'select' | 'line' | 'curve' | 'delete' | 'pan';

interface ViewBoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface HitSeg {
  pathIndex: number;
  segIndex: number;
}

interface HitNode {
  pathIndex: number;
  pointIndex: number;
  pt: Vec2;
}

interface MarqueeBox {
  startWorld: Vec2;
  curWorld: Vec2;
  crossing: boolean;
}

function defaultViewBox(widthMm: number, heightMm: number): ViewBoxRect {
  const pad = Math.max(widthMm, heightMm) * 0.1;
  return { x: -pad, y: -pad, w: widthMm + pad * 2, h: heightMm + pad * 2 };
}

function pointToSegDistSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + dx * t;
  const cy = ay + dy * t;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

function segCrossesSeg(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const side = (p: Vec2, q: Vec2, r: Vec2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const ab = side(a, b, c) * side(a, b, d);
  const cd = side(c, d, a) * side(c, d, b);
  return ab < 0 && cd < 0;
}

function segmentInMarquee(a: Vec2, b: Vec2, box: MarqueeBox): boolean {
  const minX = Math.min(box.startWorld[0], box.curWorld[0]);
  const maxX = Math.max(box.startWorld[0], box.curWorld[0]);
  const minY = Math.min(box.startWorld[1], box.curWorld[1]);
  const maxY = Math.max(box.startWorld[1], box.curWorld[1]);
  const inside = (p: Vec2) => p[0] >= minX && p[0] <= maxX && p[1] >= minY && p[1] <= maxY;
  if (!box.crossing) return inside(a) && inside(b);
  if (inside(a) || inside(b)) return true;
  const edges: [Vec2, Vec2][] = [
    [[minX, minY], [maxX, minY]],
    [[maxX, minY], [maxX, maxY]],
    [[maxX, maxY], [minX, maxY]],
    [[minX, maxY], [minX, minY]],
  ];
  return edges.some(([c, d]) => segCrossesSeg(a, b, c, d));
}

function clonePaths(paths: readonly SvgPolyline[]): SvgPolyline[] {
  return paths.map((p) => ({
    closed: p.closed,
    points: p.points.map(([x, y]) => [x, y] as Vec2),
  }));
}

export function SvgVectorEditor({
  originalPaths,
  paths,
  widthMm,
  heightMm,
  showOriginalOverlay,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onCommitPaths,
  fillHeight = true,
}: {
  originalPaths: readonly SvgPolyline[];
  paths: readonly SvgPolyline[];
  widthMm: number;
  heightMm: number;
  showOriginalOverlay: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onCommitPaths: (nextPaths: SvgPolyline[]) => void;
  fillHeight?: boolean;
}) {
  const t = useT();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const baseVb = useMemo(() => defaultViewBox(widthMm, heightMm), [widthMm, heightMm]);
  const [vb, setVb] = useState<ViewBoxRect>(baseVb);
  const [tool, setTool] = useState<VectorTool>('select');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [showOpenGaps, setShowOpenGaps] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const [svgPxSize, setSvgPxSize] = useState<{ w: number; h: number }>({ w: 800, h: 520 });

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) {
        setSvgPxSize((cur) => (cur.w === r.width && cur.h === r.height ? cur : { w: r.width, h: r.height }));
      }
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  // Editing states
  const [draftPaths, setDraftPaths] = useState<SvgPolyline[] | null>(null);
  const activePaths = draftPaths ?? paths;
  const [selectedSegs, setSelectedSegs] = useState<HitSeg[]>([]);
  const [marquee, setMarquee] = useState<MarqueeBox | null>(null);
  const [hoveredSeg, setHoveredSeg] = useState<HitSeg | null>(null);
  const [hoveredNode, setHoveredNode] = useState<HitNode | null>(null);
  const [snapTarget, setSnapTarget] = useState<Vec2 | null>(null);
  const [cursorWorld, setCursorWorld] = useState<Vec2 | null>(null);
  const [draftChain, setDraftChain] = useState<Vec2[]>([]);
  const touchPointsRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{ dist: number; midX: number; midY: number } | null>(null);

  const dragRef = useRef<
    | { kind: 'pan'; startClient: [number, number]; startVb: ViewBoxRect }
    | {
        kind: 'node';
        pathIndex: number;
        pointIndex: number;
        basePaths: SvgPolyline[];
      }
    | {
        kind: 'marquee';
        startClient: [number, number];
        curClient: [number, number];
        startWorld: Vec2;
        shift: boolean;
        hitCandidate: HitSeg | null;
      }
    | null
  >(null);

  // Reset camera cleanly only when the asset's own dimensions change (e.g. switched asset)
  useEffect(() => {
    setVb(defaultViewBox(widthMm, heightMm));
    setDraftPaths(null);
    setSelectedSegs([]);
    setMarquee(null);
    setDraftChain([]);
  }, [widthMm, heightMm]);

  // Keyboard shortcuts inside editor (tool hotkeys, Escape, Delete)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      ) {
        return;
      }
      if (e.code === 'Space') {
        setSpaceDown(true);
      }
      if (e.key === 'Escape') {
        if (marquee) {
          e.preventDefault();
          e.stopPropagation();
          dragRef.current = null;
          setMarquee(null);
        } else if (draftChain.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          setDraftChain([]);
        } else if (selectedSegs.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedSegs([]);
        }
        return;
      }
      if (e.key === 'Enter' && tool === 'curve' && draftChain.length >= 2) {
        e.preventDefault();
        e.stopPropagation();
        commitCurveDraft(draftChain);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedSegs.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        const next = weldOpenPolylines(deletePolylineSegmentsBatch(paths, selectedSegs), 1e-3);
        setSelectedSegs([]);
        setHoveredSeg(null);
        setHoveredNode(null);
        setSnapTarget(null);
        onCommitPaths(next);
        return;
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'v') {
          setTool('select');
          setDraftChain([]);
        } else if (k === 'l') {
          setTool('line');
          setDraftChain([]);
        } else if (k === 'c') {
          setTool('curve');
          setDraftChain([]);
        } else if (k === 'd' || k === 'x') {
          setTool('delete');
          setDraftChain([]);
        } else if (k === 'h') {
          setTool('pan');
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [draftChain, selectedSegs, marquee, tool, paths, onCommitPaths]);

  const mmPerPx = useMemo(
    () => Math.max(vb.w / Math.max(svgPxSize.w, 1), vb.h / Math.max(svgPxSize.h, 1)),
    [vb, svgPxSize],
  );

  const clientToWorld = (clientX: number, clientY: number): Vec2 | null => {
    const el = svgRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    // Account for preserveAspectRatio="xMidYMid meet"
    const scale = Math.min(rect.width / vb.w, rect.height / vb.h);
    const drawnW = vb.w * scale;
    const drawnH = vb.h * scale;
    const offX = (rect.width - drawnW) * 0.5;
    const offY = (rect.height - drawnH) * 0.5;
    const svgX = vb.x + (clientX - rect.left - offX) / scale;
    const svgY = vb.y + (clientY - rect.top - offY) / scale;
    // Flip SVG Y-down back to CAD Y-up world mm
    return [svgX, heightMm - svgY];
  };

  const findNearestNode = (
    world: Vec2,
    exclude?: { pathIndex: number; pointIndex: number },
    pxRadius = 11,
  ): HitNode | null => {
    const tol = mmPerPx * pxRadius;
    const tolSq = tol * tol;
    let best: HitNode | null = null;
    let bestSq = tolSq;
    for (let pi = 0; pi < activePaths.length; pi += 1) {
      const poly = activePaths[pi]!;
      for (let vi = 0; vi < poly.points.length; vi += 1) {
        if (exclude && exclude.pathIndex === pi && exclude.pointIndex === vi) continue;
        const p = poly.points[vi]!;
        const dSq = (world[0] - p[0]) ** 2 + (world[1] - p[1]) ** 2;
        if (dSq < bestSq) {
          bestSq = dSq;
          best = { pathIndex: pi, pointIndex: vi, pt: [p[0], p[1]] };
        }
      }
    }
    return best;
  };

  const findNearestSegment = (world: Vec2, pxRadius = 8): HitSeg | null => {
    const tol = mmPerPx * pxRadius;
    let bestSq = tol * tol;
    let best: HitSeg | null = null;
    for (let pi = 0; pi < activePaths.length; pi += 1) {
      const poly = activePaths[pi]!;
      const n = poly.points.length;
      const segs = poly.closed ? n : n - 1;
      for (let si = 0; si < segs; si += 1) {
        const a = poly.points[si]!;
        const b = poly.points[(si + 1) % n]!;
        const dSq = pointToSegDistSq(world[0], world[1], a[0], a[1], b[0], b[1]);
        if (dSq < bestSq) {
          bestSq = dSq;
          best = { pathIndex: pi, segIndex: si };
        }
      }
    }
    return best;
  };

  const resolveSnappedPoint = (
    world: Vec2,
    exclude?: { pathIndex: number; pointIndex: number },
  ): { pt: Vec2; snapped: boolean } => {
    if (!snapEnabled) return { pt: world, snapped: false };
    const hit = findNearestNode(world, exclude, 12);
    if (hit) return { pt: hit.pt, snapped: true };
    // Also snap to first point of active draftChain so loops can close cleanly
    if (draftChain.length >= 2) {
      const first = draftChain[0]!;
      const tol = mmPerPx * 12;
      if (Math.hypot(world[0] - first[0], world[1] - first[1]) <= tol) {
        return { pt: [first[0], first[1]], snapped: true };
      }
    }
    return { pt: world, snapped: false };
  };

  const commitCurveDraft = (pts: readonly Vec2[]) => {
    if (pts.length < 2) {
      setDraftChain([]);
      return;
    }
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    const isClosed = pts.length >= 3 && Math.hypot(first[0] - last[0], first[1] - last[1]) <= 0.05;
    const ctrl = isClosed ? pts.slice(0, -1) : pts;
    const sampled = sampleCatmullRomCurve(ctrl, 10, isClosed);
    const next = weldOpenPolylines([...paths, { points: sampled, closed: isClosed }], 1e-3);
    setDraftChain([]);
    onCommitPaths(next);
  };

  const zoomBy = (factor: number, anchorClient?: [number, number]) => {
    setVb((cur) => {
      const nextW = Math.max(baseVb.w / 60, Math.min(baseVb.w * 6, cur.w * factor));
      const nextH = Math.max(baseVb.h / 60, Math.min(baseVb.h * 6, cur.h * factor));
      let ax = cur.x + cur.w * 0.5;
      let ay = cur.y + cur.h * 0.5;
      if (anchorClient && svgRef.current) {
        const rect = svgRef.current.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const scale = Math.min(rect.width / cur.w, rect.height / cur.h);
          const drawnW = cur.w * scale;
          const drawnH = cur.h * scale;
          const offX = (rect.width - drawnW) * 0.5;
          const offY = (rect.height - drawnH) * 0.5;
          ax = cur.x + (anchorClient[0] - rect.left - offX) / scale;
          ay = cur.y + (anchorClient[1] - rect.top - offY) / scale;
        }
      }
      const rx = (ax - cur.x) / cur.w;
      const ry = (ay - cur.y) / cur.h;
      return {
        x: ax - rx * nextW,
        y: ay - ry * nextH,
        w: nextW,
        h: nextH,
      };
    });
  };

  const panByPixels = (dxPx: number, dyPx: number) => {
    setVb((cur) => {
      const el = svgRef.current;
      if (!el) return cur;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return cur;
      const scale = Math.min(rect.width / cur.w, rect.height / cur.h);
      return {
        ...cur,
        x: cur.x - dxPx / Math.max(scale, 1e-6),
        y: cur.y - dyPx / Math.max(scale, 1e-6),
      };
    });
  };

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: globalThis.WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      // Exact match to camera.ts: MacBook pinch (ctrlKey), Cmd/Alt wheel, two-finger trackpad pan, mouse wheel zoom
      if (e.ctrlKey) {
        zoomBy(Math.exp(e.deltaY * 0.015), [e.clientX, e.clientY]);
        return;
      }
      if (e.altKey || e.metaKey) {
        const steps = Math.max(-4, Math.min(4, e.deltaY / 100));
        zoomBy(Math.pow(0.90, steps), [e.clientX, e.clientY]);
        return;
      }
      if (Math.abs(e.deltaX) > 0 || Math.abs(e.deltaY) < 30) {
        panByPixels(-e.deltaX, -e.deltaY);
        return;
      }
      const steps = Math.max(-4, Math.min(4, e.deltaY / 100));
      zoomBy(Math.pow(0.90, steps), [e.clientX, e.clientY]);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [baseVb]);

  const handlePointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch') {
      touchPointsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointsRef.current.size >= 2) {
        const pts = [...touchPointsRef.current.values()];
        const a = pts[0]!;
        const b = pts[1]!;
        pinchStateRef.current = {
          dist: Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1),
          midX: (a.x + b.x) * 0.5,
          midY: (a.y + b.y) * 0.5,
        };
        dragRef.current = null;
        setDraftPaths(null);
        setMarquee(null);
        e.preventDefault();
        return;
      }
    }

    if (e.button === 1 || spaceDown || tool === 'pan') {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        kind: 'pan',
        startClient: [e.clientX, e.clientY],
        startVb: vb,
      };
      return;
    }

    if (e.button === 2) {
      e.preventDefault();
      if (tool === 'curve' && draftChain.length >= 2) commitCurveDraft(draftChain);
      else setDraftChain([]);
      return;
    }

    if (e.button !== 0) return;
    const world = clientToWorld(e.clientX, e.clientY);
    if (!world) return;

    if (tool === 'delete') {
      const seg = findNearestSegment(world);
      if (seg) {
        const next = weldOpenPolylines(
          deletePolylineSegment(paths, seg.pathIndex, seg.segIndex),
          1e-3,
        );
        setHoveredSeg(null);
        setSelectedSegs([]);
        setHoveredNode(null);
        setSnapTarget(null);
        onCommitPaths(next);
      }
      return;
    }

    if (tool === 'line') {
      const { pt } = resolveSnappedPoint(world);
      if (draftChain.length === 0) {
        setDraftChain([pt]);
      } else {
        const prev = draftChain[draftChain.length - 1]!;
        if (Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) <= 1e-4) return;
        const added: SvgPolyline = { points: [prev, pt], closed: false };
        const next = weldOpenPolylines([...paths, added], 1e-3);
        onCommitPaths(next);
        // Stop chaining if the line just snapped back onto an existing vertex (closed a loop or joined a node)
        const snappedToExisting = snapEnabled && Boolean(findNearestNode(pt, undefined, 4));
        setDraftChain(snappedToExisting ? [] : [pt]);
      }
      return;
    }

    if (tool === 'curve') {
      const { pt } = resolveSnappedPoint(world);
      if (draftChain.length >= 2) {
        const first = draftChain[0]!;
        if (Math.hypot(pt[0] - first[0], pt[1] - first[1]) <= 1e-3) {
          commitCurveDraft([...draftChain, pt]);
          return;
        }
      }
      setDraftChain([...draftChain, pt]);
      return;
    }

    // Select / Drag Nodes + Marquee Box tool
    const nodeHit = findNearestNode(world, undefined, 11);
    if (nodeHit) {
      e.currentTarget.setPointerCapture(e.pointerId);
      const base = clonePaths(paths);
      setDraftPaths(base);
      setSelectedSegs([]);
      dragRef.current = {
        kind: 'node',
        pathIndex: nodeHit.pathIndex,
        pointIndex: nodeHit.pointIndex,
        basePaths: base,
      };
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const segHit = findNearestSegment(world, 8);
    dragRef.current = {
      kind: 'marquee',
      startClient: [e.clientX, e.clientY],
      curClient: [e.clientX, e.clientY],
      startWorld: world,
      shift: e.shiftKey,
      hitCandidate: segHit,
    };
  };

  const handlePointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch' && touchPointsRef.current.has(e.pointerId)) {
      touchPointsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPointsRef.current.size >= 2) {
        const pts = [...touchPointsRef.current.values()];
        const a = pts[0]!;
        const b = pts[1]!;
        const dist = Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1);
        const midX = (a.x + b.x) * 0.5;
        const midY = (a.y + b.y) * 0.5;
        const prev = pinchStateRef.current;
        if (!prev) {
          pinchStateRef.current = { dist, midX, midY };
          return;
        }
        const scale = prev.dist / dist;
        if (Number.isFinite(scale) && Math.abs(1 - scale) > 0.012) {
          zoomBy(scale, [midX, midY]);
        }
        panByPixels(midX - prev.midX, midY - prev.midY);
        pinchStateRef.current = { dist, midX, midY };
        return;
      }
      if (pinchStateRef.current) return;
    }

    const drag = dragRef.current;
    if (drag?.kind === 'pan' && svgRef.current) {
      const rect = svgRef.current.getBoundingClientRect();
      const scale = Math.min(rect.width / drag.startVb.w, rect.height / drag.startVb.h);
      const dx = (e.clientX - drag.startClient[0]) / Math.max(scale, 1e-6);
      const dy = (e.clientY - drag.startClient[1]) / Math.max(scale, 1e-6);
      setVb({
        ...drag.startVb,
        x: drag.startVb.x - dx,
        y: drag.startVb.y - dy,
      });
      return;
    }

    const world = clientToWorld(e.clientX, e.clientY);
    if (!world) return;

    if (drag?.kind === 'node') {
      const { pt, snapped } = resolveSnappedPoint(world, {
        pathIndex: drag.pathIndex,
        pointIndex: drag.pointIndex,
      });
      setSnapTarget(snapped ? pt : null);
      const next = clonePaths(drag.basePaths);
      const poly = next[drag.pathIndex];
      if (poly && poly.points[drag.pointIndex]) {
        poly.points[drag.pointIndex] = [pt[0], pt[1]];
      }
      setDraftPaths(next);
      return;
    }

    if (drag?.kind === 'marquee') {
      drag.curClient = [e.clientX, e.clientY];
      const distPx = Math.hypot(e.clientX - drag.startClient[0], e.clientY - drag.startClient[1]);
      if (distPx > 4) {
        setMarquee({
          startWorld: drag.startWorld,
          curWorld: world,
          crossing: e.clientX < drag.startClient[0],
        });
      }
      return;
    }

    if (tool === 'line' || tool === 'curve') {
      const { pt, snapped } = resolveSnappedPoint(world);
      setCursorWorld(pt);
      setSnapTarget(snapped ? pt : null);
      setHoveredNode(null);
      setHoveredSeg(null);
      return;
    }

    setCursorWorld(world);
    const nodeHit = tool === 'select' ? findNearestNode(world, undefined, 11) : null;
    setHoveredNode(nodeHit);
    setSnapTarget(null);
    setHoveredSeg(nodeHit ? null : findNearestSegment(world, 8));
  };

  const handlePointerUp = (e: PointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'touch') {
      touchPointsRef.current.delete(e.pointerId);
      if (touchPointsRef.current.size < 2) {
        if (pinchStateRef.current) {
          if (touchPointsRef.current.size === 0) pinchStateRef.current = null;
          dragRef.current = null;
          setMarquee(null);
          return;
        }
      } else {
        const pts = [...touchPointsRef.current.values()];
        const a = pts[0]!;
        const b = pts[1]!;
        pinchStateRef.current = {
          dist: Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1),
          midX: (a.x + b.x) * 0.5,
          midY: (a.y + b.y) * 0.5,
        };
        return;
      }
    }
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (drag.kind === 'node') {
      setSnapTarget(null);
      const committed = draftPaths ? weldOpenPolylines(draftPaths, 1e-3) : clonePaths(paths);
      setDraftPaths(null);
      onCommitPaths(committed);
      return;
    }
    if (drag.kind === 'marquee') {
      setMarquee(null);
      const distPx = Math.hypot(
        drag.curClient[0] - drag.startClient[0],
        drag.curClient[1] - drag.startClient[1],
      );
      if (distPx <= 4) {
        if (drag.hitCandidate) {
          const hit = drag.hitCandidate;
          if (drag.shift) {
            setSelectedSegs((cur) => {
              const idx = cur.findIndex(
                (s) => s.pathIndex === hit.pathIndex && s.segIndex === hit.segIndex,
              );
              return idx >= 0 ? [...cur.slice(0, idx), ...cur.slice(idx + 1)] : [...cur, hit];
            });
          } else {
            setSelectedSegs([hit]);
          }
        } else if (!drag.shift) {
          setSelectedSegs([]);
        }
        return;
      }

      const endWorld = clientToWorld(drag.curClient[0], drag.curClient[1]);
      if (!endWorld) return;
      const box: MarqueeBox = {
        startWorld: drag.startWorld,
        curWorld: endWorld,
        crossing: drag.curClient[0] < drag.startClient[0],
      };
      const matched: HitSeg[] = [];
      for (let pi = 0; pi < activePaths.length; pi += 1) {
        const poly = activePaths[pi]!;
        const n = poly.points.length;
        const segs = poly.closed ? n : n - 1;
        for (let si = 0; si < segs; si += 1) {
          const a = poly.points[si]!;
          const b = poly.points[(si + 1) % n]!;
          if (segmentInMarquee(a, b, box)) {
            matched.push({ pathIndex: pi, segIndex: si });
          }
        }
      }
      if (drag.shift) {
        setSelectedSegs((cur) => {
          const seen = new Set(cur.map((s) => `${s.pathIndex}:${s.segIndex}`));
          const next = [...cur];
          for (const m of matched) {
            const k = `${m.pathIndex}:${m.segIndex}`;
            if (!seen.has(k)) {
              seen.add(k);
              next.push(m);
            }
          }
          return next;
        });
      } else {
        setSelectedSegs(matched);
      }
    }
  };

  const handleDoubleClick = (e: MouseEvent<SVGSVGElement>) => {
    if (tool === 'curve' && draftChain.length >= 2) {
      e.preventDefault();
      commitCurveDraft(draftChain);
    } else if (tool === 'line' && draftChain.length > 0) {
      e.preventDefault();
      setDraftChain([]);
    }
  };

  const zoomPct = Math.round((baseVb.w / Math.max(vb.w, 1e-4)) * 100);

  const openEndpoints = useMemo(() => {
    const pts: Vec2[] = [];
    for (const p of activePaths) {
      if (!p.closed && p.points.length >= 2) {
        pts.push(p.points[0]!, p.points[p.points.length - 1]!);
      }
    }
    return pts;
  }, [activePaths]);

  const toSvgD = (list: readonly SvgPolyline[]) =>
    list
      .filter((p) => p.points.length >= 2)
      .map((p) => {
        const cmds = p.points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(3)},${(heightMm - y).toFixed(3)}`);
        if (p.closed) cmds.push('Z');
        return cmds.join(' ');
      })
      .join(' ');

  const origD = useMemo(
    () => (showOriginalOverlay ? toSvgD(originalPaths) : ''),
    [showOriginalOverlay, originalPaths, heightMm],
  );
  const activeD = useMemo(() => toSvgD(activePaths), [activePaths, heightMm]);

  const liveCurvePreviewD = useMemo(() => {
    if (tool !== 'curve' || draftChain.length === 0) return '';
    const previewPts = cursorWorld ? [...draftChain, cursorWorld] : draftChain;
    if (previewPts.length < 2) return '';
    const sampled = sampleCatmullRomCurve(previewPts, 10, false);
    return sampled
      .map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(3)},${(heightMm - y).toFixed(3)}`)
      .join(' ');
  }, [tool, draftChain, cursorWorld, heightMm]);

  const hoveredOrSelectedLine = (target: HitSeg | null) => {
    if (!target) return null;
    const poly = activePaths[target.pathIndex];
    if (!poly) return null;
    const a = poly.points[target.segIndex];
    const b = poly.points[(target.segIndex + 1) % poly.points.length];
    if (!a || !b) return null;
    return { a, b };
  };

  const selCoordsList = useMemo(
    () =>
      selectedSegs
        .map((s) => hoveredOrSelectedLine(s))
        .filter((item): item is { a: Vec2; b: Vec2 } => item !== null),
    [selectedSegs, activePaths],
  );
  const hovCoords = hoveredOrSelectedLine(hoveredSeg);

  const editorCursor = spaceDown || tool === 'pan' ? 'grab' : tool === 'delete' ? 'not-allowed' : tool === 'line' || tool === 'curve' ? 'crosshair' : hoveredNode ? 'move' : 'default';

  return (
    <div
      style={{
        borderRadius: 10,
        background: '#14161b',
        border: `1px solid ${cssVar('border')}`,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        overscrollBehavior: 'contain',
        ...(fillHeight ? { flex: 1, minHeight: 260, height: '100%' } : null),
      }}
    >
      {/* Vector cleanup toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          flexWrap: 'wrap',
          padding: '7px 10px',
          borderBottom: `1px solid ${cssVar('border-muted')}`,
          background: cssVar('chrome-inset'),
          flex: 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <ToolBtn active={tool === 'select'} onClick={() => { setTool('select'); setDraftChain([]); }} title={t('paf.svg.selectTitle')}>
            <MousePointer size={13} />
            <span>{t('paf.svg.selectDrag')}</span>
          </ToolBtn>
          <ToolBtn active={tool === 'line'} onClick={() => { setTool('line'); setDraftChain([]); }} title={t('paf.svg.lineTitle')}>
            <PenLine size={13} />
            <span>{t('paf.svg.line')}</span>
          </ToolBtn>
          <ToolBtn active={tool === 'curve'} onClick={() => { setTool('curve'); setDraftChain([]); }} title={t('paf.svg.curveTitle')}>
            <Spline size={13} />
            <span>{t('paf.svg.curve')}</span>
          </ToolBtn>
          <ToolBtn active={tool === 'delete'} danger onClick={() => { setTool('delete'); setDraftChain([]); }} title={t('paf.svg.deleteTitle')}>
            <Trash2 size={13} />
            <span>{t('common.delete')}</span>
          </ToolBtn>
          <ToolBtn active={tool === 'pan'} onClick={() => setTool('pan')} title={t('paf.svg.panTitle')}>
            <Hand size={13} />
          </ToolBtn>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <ToolBtn active={snapEnabled} onClick={() => setSnapEnabled((s) => !s)} title={t('paf.svg.snapTitle')}>
            <Magnet size={13} />
            <span>{t('paf.svg.snap')}</span>
          </ToolBtn>
          <ToolBtn
            active={showOpenGaps}
            onClick={() => setShowOpenGaps((g) => !g)}
            title={t('paf.svg.gapsTitle')}
          >
            <span>{t('paf.svg.gapsCount', { count: openEndpoints.length })}</span>
          </ToolBtn>

          {selectedSegs.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                const next = weldOpenPolylines(
                  deletePolylineSegmentsBatch(paths, selectedSegs),
                  1e-3,
                );
                setSelectedSegs([]);
                setHoveredSeg(null);
                setHoveredNode(null);
                setSnapTarget(null);
                onCommitPaths(next);
              }}
              style={toolbarMiniBtnStyle(true)}
              title={
                selectedSegs.length === 1
                  ? t('paf.svg.deleteSegOne')
                  : t('paf.svg.deleteSegMany', { count: selectedSegs.length })
              }
            >
              <Trash2 size={12} />
              {selectedSegs.length > 1 ? <span style={{ marginLeft: 3 }}>{selectedSegs.length}</span> : null}
            </button>
          ) : null}

          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            style={{ ...toolbarMiniBtnStyle(false), opacity: canUndo ? 1 : 0.38 }}
            title={t('paf.svg.undoTitle')}
          >
            <Undo2 size={13} />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            style={{ ...toolbarMiniBtnStyle(false), opacity: canRedo ? 1 : 0.38 }}
            title={t('paf.svg.redoTitle')}
          >
            <Redo2 size={13} />
          </button>

          <button type="button" onClick={() => zoomBy(1 / 1.35)} style={toolbarMiniBtnStyle(false)} title={t('paf.svg.zoomIn')}>
            <ZoomIn size={13} />
          </button>
          <span style={{ fontSize: 11, color: cssVar('text-muted'), minWidth: 36, textAlign: 'center' }}>
            {zoomPct}%
          </span>
          <button type="button" onClick={() => zoomBy(1.35)} style={toolbarMiniBtnStyle(false)} title={t('paf.svg.zoomOut')}>
            <ZoomOut size={13} />
          </button>
          <button type="button" onClick={() => setVb(baseVb)} style={toolbarMiniBtnStyle(false)} title={t('paf.svg.fitScreen')}>
            <Maximize2 size={12} />
          </button>
        </div>
      </div>

      {/* Interactive SVG Canvas */}
      <svg
        ref={svgRef}
        viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          width: '100%',
          ...(fillHeight ? { flex: 1, minHeight: 0 } : { height: 320 }),
          display: 'block',
          cursor: editorCursor,
          touchAction: 'none',
          overscrollBehavior: 'contain',
          userSelect: 'none',
        }}
        preserveAspectRatio="xMidYMid meet"
      >
        {showOriginalOverlay && origD ? (
          <path
            d={origD}
            fill="none"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth={1.2}
            strokeDasharray="4 4"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}

        {activeD ? (
          <path
            d={activeD}
            fill="none"
            stroke="#7dd3fc"
            strokeWidth={1.8}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}

        {hovCoords ? (
          <line
            x1={hovCoords.a[0]}
            y1={heightMm - hovCoords.a[1]}
            x2={hovCoords.b[0]}
            y2={heightMm - hovCoords.b[1]}
            stroke={tool === 'delete' ? '#f87171' : '#fde047'}
            strokeWidth={3.2}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}

        {selCoordsList.map((sc, idx) => (
          <line
            key={`sel_${idx}`}
            x1={sc.a[0]}
            y1={heightMm - sc.a[1]}
            x2={sc.b[0]}
            y2={heightMm - sc.b[1]}
            stroke="#f59e0b"
            strokeWidth={3.2}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ))}

        {/* Draft line or Catmull-Rom curve */}
        {tool === 'line' && draftChain.length > 0 && cursorWorld ? (
          <line
            x1={draftChain[draftChain.length - 1]![0]}
            y1={heightMm - draftChain[draftChain.length - 1]![1]}
            x2={cursorWorld[0]}
            y2={heightMm - cursorWorld[1]}
            stroke="#34d399"
            strokeWidth={1.8}
            strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}

        {tool === 'curve' && liveCurvePreviewD ? (
          <path
            d={liveCurvePreviewD}
            fill="none"
            stroke="#34d399"
            strokeWidth={1.8}
            strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}

        {/* Curve control points */}
        {tool === 'curve'
          ? draftChain.map((pt, idx) => (
              <circle
                key={`cp_${idx}`}
                cx={pt[0]}
                cy={heightMm - pt[1]}
                r={mmPerPx * 4}
                fill="#34d399"
                stroke="#0f172a"
                strokeWidth={mmPerPx * 1.2}
              />
            ))
          : null}

        {/* Vertex dots when selecting/dragging or zoomed in */}
        {(tool === 'select' || tool === 'line' || tool === 'curve') &&
          activePaths.map((poly, pi) =>
            poly.points.map(([px, py], vi) => {
              const isHov = hoveredNode?.pathIndex === pi && hoveredNode?.pointIndex === vi;
              if (!isHov && zoomPct < 130 && poly.points.length > 40) return null;
              return (
                <circle
                  key={`v_${pi}_${vi}`}
                  cx={px}
                  cy={heightMm - py}
                  r={mmPerPx * (isHov ? 5.2 : 2.8)}
                  fill={isHov ? '#fde047' : '#bae6fd'}
                  stroke="#0f172a"
                  strokeWidth={mmPerPx * 1}
                />
              );
            }),
          )}

        {/* Open loop endpoints highlighted in amber only when Show Gaps is toggled on */}
        {showOpenGaps &&
          openEndpoints.map(([px, py], i) => {
            const half = mmPerPx * 3.8;
            return (
              <rect
                key={`open_${i}`}
                x={px - half}
                y={heightMm - py - half}
                width={half * 2}
                height={half * 2}
                fill="none"
                stroke="#fbbf24"
                strokeWidth={mmPerPx * 1.5}
              />
            );
          })}

        {/* Active endpoint snap ring */}
        {snapTarget ? (
          <circle
            cx={snapTarget[0]}
            cy={heightMm - snapTarget[1]}
            r={mmPerPx * 7.5}
            fill="none"
            stroke="#4ade80"
            strokeWidth={mmPerPx * 2}
          />
        ) : null}

        {/* Marquee selection rectangle (L->R = Inside solid, R->L = Crossing dashed) */}
        {marquee ? (
          <rect
            x={Math.min(marquee.startWorld[0], marquee.curWorld[0])}
            y={heightMm - Math.max(marquee.startWorld[1], marquee.curWorld[1])}
            width={Math.max(Math.abs(marquee.curWorld[0] - marquee.startWorld[0]), mmPerPx)}
            height={Math.max(Math.abs(marquee.curWorld[1] - marquee.startWorld[1]), mmPerPx)}
            fill={marquee.crossing ? 'rgba(56, 189, 248, 0.14)' : 'rgba(245, 158, 11, 0.14)'}
            stroke={marquee.crossing ? '#38bdf8' : '#f59e0b'}
            strokeWidth={1.5}
            strokeDasharray={marquee.crossing ? '5 3' : undefined}
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>

      {/* Subtle status / hint footer */}
      <div
        style={{
          padding: '5px 10px',
          fontSize: 11,
          color: cssVar('text-muted'),
          borderTop: `1px solid ${cssVar('border-muted')}`,
          display: 'flex',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <span>
          {tool === 'select'
            ? t('paf.svg.hintSelect')
            : tool === 'line'
              ? t('paf.svg.hintLine')
              : tool === 'curve'
                ? t('paf.svg.hintCurve')
                : tool === 'delete'
                  ? t('paf.svg.hintDelete')
                  : t('paf.svg.hintPan')}
        </span>
        <span>{t('paf.svg.hintNav')}</span>
      </div>
    </div>
  );
}

function ToolBtn({
  active,
  danger,
  onClick,
  title,
  children,
}: {
  active?: boolean;
  danger?: boolean;
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        height: 26,
        padding: '0 8px',
        borderRadius: 6,
        border: `1px solid ${
          active
            ? danger
              ? cssVar('danger')
              : cssVar('accent-border-strong')
            : cssVar('border')
        }`,
        background: active
          ? danger
            ? cssVar('danger-soft')
            : cssVar('accent-soft')
          : cssVar('section-bg'),
        color: active ? (danger ? cssVar('danger') : cssVar('accent')) : cssVar('text-faint'),
        fontSize: 11.5,
        fontWeight: 600,
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
      }}
    >
      {children}
    </button>
  );
}

function toolbarMiniBtnStyle(danger: boolean): React.CSSProperties {
  return {
    height: 26,
    minWidth: 26,
    padding: '0 6px',
    borderRadius: 6,
    border: `1px solid ${danger ? cssVar('danger') : cssVar('border')}`,
    background: danger ? cssVar('danger-soft') : cssVar('section-bg'),
    color: danger ? cssVar('danger') : cssVar('text-faint'),
    fontSize: 11.5,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
  };
}
