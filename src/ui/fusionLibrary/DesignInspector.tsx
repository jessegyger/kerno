import React, { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Bookmark,
  BookmarkCheck,
  Box,
  Camera,
  ChevronDown,
  Cloud,
  Crosshair,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  GitBranch,
  Layers,
  Loader2,
  MoreHorizontal,
  PanelBottom,
  PanelRight,
  PenTool,
  Play,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Sliders,
  Trash2,
  Upload,
} from 'lucide-react';
import type { CloudFusionDesignSummary } from '../../cloud/plans';
import { CLOUD_SYNC_BUILD_ENABLED, formatBytes } from '../../cloud/plans';
import { useCloudStore } from '../../cloud/cloudStore';
import type { LibraryDesignEntry, LibraryDesignMeta } from '../../fusion/bridge';
import {
  computeSolidBounds,
  matchBodiesToSolidIndices,
  sortLibraryBodyIndices,
  type BodyListSort,
} from '../../fusion/bodyMatch';
import { useFusionLibraryStore } from '../../fusion/fusionLibraryStore';
import type { TessellatedSolid } from '../../kernel/client';
import { FusionSketchesCard } from '../FusionSketchesCard';
import {
  Part3dPreview,
  renderSolidsToPngBlob,
  renderSolidThumbDataUrl,
  type Part3dPreviewCameraApi,
} from '../PartPreviewCanvas';
import { cssVar } from '../theme';
import { StatusBadges } from './DesignCard';
import { formatShortDate, type DesignStatusSummary } from './helpers';
import {
  clearSavedOrbitView,
  getSavedOrbitView,
  listSavedOrbitViewKeys,
  makeOrbitViewKey,
  saveOrbitView,
} from './savedViews';

type DeckTab = 'solids' | 'sketches' | 'params' | 'files';
type DeckDock = 'right' | 'bottom';

const btnStyle = (primary = false, danger = false): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 30,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${
    danger
      ? cssVar('danger-border')
      : primary
        ? cssVar('accent-border-strong')
        : cssVar('border')
  }`,
  background: danger
    ? cssVar('danger-bg')
    : primary
      ? cssVar('accent-soft')
      : cssVar('surface-raised'),
  color: danger ? cssVar('danger') : primary ? cssVar('accent') : cssVar('text'),
  fontSize: 12,
  fontWeight: primary ? 650 : 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flex: 'none',
});

const iconBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 26,
  height: 26,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface-raised'),
  color: cssVar('text-muted'),
  cursor: 'pointer',
  padding: 0,
  flex: 'none',
};

const menuItemStyle = (danger = false): CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '7px 10px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: danger ? cssVar('danger') : cssVar('text'),
  fontSize: 12,
  textAlign: 'left',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
});

interface Props {
  entry: LibraryDesignEntry | null;
  status: DesignStatusSummary | null;
  cloudDesign?: CloudFusionDesignSummary;
  activeMeta: LibraryDesignMeta | null;
  activeSolids: TessellatedSolid[] | null;
  isJobRunning: boolean;
  onOpenBackupDrawer: () => void;
}

export const DesignInspector: React.FC<Props> = ({
  entry,
  status,
  cloudDesign,
  activeMeta,
  activeSolids,
  isJobRunning,
  onOpenBackupDrawer,
}) => {
  const connected = useFusionLibraryStore((s) => s.connected);
  const previewLoading = useFusionLibraryStore((s) => s.previewLoading);
  const previewProgress = useFusionLibraryStore((s) => s.previewProgress);
  const previewError = useFusionLibraryStore((s) => s.previewError);
  const activeSolidBboxes = useFusionLibraryStore((s) => s.activeSolidBboxes);
  const tessellatedSolidIndices = useFusionLibraryStore((s) => s.tessellatedSolidIndices);
  const cloudSyncJob = useFusionLibraryStore((s) => s.cloudSyncJob);
  const formats = useFusionLibraryStore((s) => s.formats);

  const connect = useFusionLibraryStore((s) => s.connect);
  const selectDesign = useFusionLibraryStore((s) => s.selectDesign);
  const cancelPreview = useFusionLibraryStore((s) => s.cancelPreview);
  const ensureSolidsTessellated = useFusionLibraryStore((s) => s.ensureSolidsTessellated);
  const exportKeys = useFusionLibraryStore((s) => s.exportKeys);
  const openInFusionImport = useFusionLibraryStore((s) => s.openInFusionImport);
  const openInFusionApp = useFusionLibraryStore((s) => s.openInFusionApp);
  const createNewDesignWithVisible = useFusionLibraryStore((s) => s.createNewDesignWithVisible);
  const insertStepIntoWorkspace = useFusionLibraryStore((s) => s.insertStepIntoWorkspace);
  const insertBodyIntoWorkspace = useFusionLibraryStore((s) => s.insertBodyIntoWorkspace);
  const downloadFile = useFusionLibraryStore((s) => s.downloadFile);
  const downloadAllDesignFiles = useFusionLibraryStore((s) => s.downloadAllDesignFiles);
  const downloadBodyFile = useFusionLibraryStore((s) => s.downloadBodyFile);
  const saveThumbnail = useFusionLibraryStore((s) => s.saveThumbnail);
  const syncKeysToCloud = useFusionLibraryStore((s) => s.syncKeysToCloud);
  const downloadKeysFromCloud = useFusionLibraryStore((s) => s.downloadKeysFromCloud);
  const resumeIncompleteImport = useFusionLibraryStore((s) => s.resumeIncompleteImport);
  const deleteDesigns = useFusionLibraryStore((s) => s.deleteDesigns);
  const removeDesignsFromLibrary = useFusionLibraryStore((s) => s.removeDesignsFromLibrary);

  const cloudUser = useCloudStore((s) => s.user);
  const isProCloud = Boolean(CLOUD_SYNC_BUILD_ENABLED && cloudUser?.tier === 'pro');

  const [deckTab, setDeckTab] = useState<DeckTab>('solids');
  const [deckDock, setDeckDock] = useState<DeckDock>(() => {
    try {
      const saved = window.localStorage.getItem('kerno.fusionLib.v2.deckDock');
      if (saved === 'right' || saved === 'bottom') return saved;
    } catch {
      // ignore
    }
    return 'right';
  });
  const [deckWidth, setDeckWidth] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('kerno.fusionLib.v2.deckWidth'));
      if (Number.isFinite(n) && n >= 240 && n <= 540) return n;
    } catch {
      // ignore
    }
    return 320;
  });
  const [deckHeight, setDeckHeight] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('kerno.fusionLib.v2.deckHeight'));
      if (Number.isFinite(n) && n >= 120 && n <= 480) return n;
    } catch {
      // ignore
    }
    return 210;
  });
  const [openMenuOpen, setOpenMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [selectedBodyIdx, setSelectedBodyIdx] = useState<number | null>(null);
  const [hiddenBodyIndices, setHiddenBodyIndices] = useState<Set<number>>(() => new Set());
  const [isolatedBodyIdx, setIsolatedBodyIdx] = useState<number | null>(null);
  const [frameVersion, setFrameVersion] = useState(0);
  const [bodySort, setBodySort] = useState<BodyListSort>('default');
  const [bodyThumbs, setBodyThumbs] = useState<Record<string, string>>({});
  const [savedViewKeys, setSavedViewKeys] = useState<Set<string>>(() => listSavedOrbitViewKeys());
  const [justSavedView, setJustSavedView] = useState(false);
  const [justSavedCover, setJustSavedCover] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraApiRef = useRef<Part3dPreviewCameraApi | null>(null);
  const bodyCardRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    try {
      window.localStorage.setItem('kerno.fusionLib.v2.deckDock', deckDock);
    } catch {
      // ignore
    }
  }, [deckDock]);

  // Reset per-design selection when switching designs
  useEffect(() => {
    setSelectedBodyIdx(null);
    setIsolatedBodyIdx(null);
    setHiddenBodyIndices(new Set());
    setOpenMenuOpen(false);
    setMoreMenuOpen(false);
    setFrameVersion((v) => v + 1);
    bodyCardRefs.current = {};
  }, [entry?.key]);

  // Respect Fusion's initial hidden body flags
  useEffect(() => {
    const bodies = activeMeta?.bodies;
    if (!bodies) return;
    const initHidden = new Set<number>();
    bodies.forEach((b, idx) => {
      if (b.visible === false) initHidden.add(idx);
    });
    setHiddenBodyIndices(initHidden);
    setFrameVersion((v) => v + 1);
  }, [entry?.key, activeMeta?.bodies]);

  // Close menus on outside click / Escape
  useEffect(() => {
    if (!openMenuOpen && !moreMenuOpen) return;
    const close = () => {
      setOpenMenuOpen(false);
      setMoreMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenuOpen, moreMenuOpen]);

  // Generate mini 3D thumbnails for each solid in the design (batched via rAF)
  useEffect(() => {
    const key = entry?.key;
    if (!key || !activeSolids || activeSolids.length === 0 || typeof document === 'undefined') return;
    let cancelled = false;
    let rafId = 0;
    const pending: number[] = [];
    activeSolids.forEach((s, idx) => {
      if ((s.faces.length > 0 || s.edges.length > 0) && !bodyThumbs[`${key}:${idx}`]) {
        pending.push(idx);
      }
    });
    if (pending.length === 0) return;

    let cursor = 0;
    const step = () => {
      if (cancelled) return;
      const updates: Record<string, string> = {};
      const end = Math.min(cursor + 4, pending.length);
      for (; cursor < end; cursor += 1) {
        const sIdx = pending[cursor]!;
        const solid = activeSolids[sIdx];
        if (!solid) continue;
        const url = renderSolidThumbDataUrl(solid);
        if (url) updates[`${key}:${sIdx}`] = url;
      }
      if (Object.keys(updates).length > 0 && !cancelled) {
        setBodyThumbs((prev) => ({ ...prev, ...updates }));
      }
      if (cursor < pending.length && !cancelled) {
        rafId = window.requestAnimationFrame(step);
      }
    };
    rafId = window.requestAnimationFrame(step);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [entry?.key, activeSolids]);

  const bodies = useMemo(() => activeMeta?.bodies ?? [], [activeMeta?.bodies]);
  const params = useMemo(() => activeMeta?.parameters ?? [], [activeMeta?.parameters]);
  const files = useMemo(() => Object.values(entry?.files ?? {}), [entry?.files]);

  const solidBounds = useMemo(
    () => (activeSolids ? computeSolidBounds(activeSolids, activeSolidBboxes) : []),
    [activeSolids, activeSolidBboxes],
  );

  const stepIncludesAllBodies = useMemo(() => {
    if (!activeMeta?.bodies || !activeSolids) return false;
    return (
      Boolean(activeMeta.allBodiesExported) ||
      activeSolids.length >= activeMeta.bodies.length
    );
  }, [activeMeta?.allBodiesExported, activeMeta?.bodies, activeSolids]);

  const bodySolidIndices = useMemo(() => {
    if (!activeSolids || activeSolids.length === 0) return bodies.map((_, idx) => idx);
    if (bodies.length === 0) return activeSolids.map((_, idx) => idx);
    return matchBodiesToSolidIndices(bodies, solidBounds, stepIncludesAllBodies);
  }, [bodies, activeSolids, solidBounds, stepIncludesAllBodies]);

  const sortedBodyIndices = useMemo(
    () => sortLibraryBodyIndices(bodies, bodySort),
    [bodies, bodySort],
  );

  const tessellatedSet = useMemo(
    () => new Set(tessellatedSolidIndices),
    [tessellatedSolidIndices],
  );

  const hiddenSolidIndices = useMemo(() => {
    const out = new Set<number>();
    const total = Math.max(bodies.length, activeSolids?.length ?? 0);
    for (let bIdx = 0; bIdx < total; bIdx += 1) {
      const sIdx = bodySolidIndices[bIdx] ?? bIdx;
      if (isolatedBodyIdx !== null) {
        if (bIdx !== isolatedBodyIdx) out.add(sIdx);
      } else if (hiddenBodyIndices.has(bIdx)) {
        out.add(sIdx);
      }
    }
    return out;
  }, [bodies.length, activeSolids?.length, bodySolidIndices, hiddenBodyIndices, isolatedBodyIdx]);

  const visibleSolidIndices = useMemo(() => {
    if (!activeSolids) return undefined;
    const out: number[] = [];
    for (let i = 0; i < activeSolids.length; i += 1) {
      if (!hiddenSolidIndices.has(i)) out.push(i);
    }
    return out;
  }, [activeSolids, hiddenSolidIndices]);

  const highlightedSolidIndex =
    selectedBodyIdx !== null && !hiddenSolidIndices.has(bodySolidIndices[selectedBodyIdx] ?? selectedBodyIdx)
      ? (bodySolidIndices[selectedBodyIdx] ?? selectedBodyIdx)
      : null;

  const hasHiddenBodies = hiddenSolidIndices.size > 0;
  const totalBodyCount = Math.max(bodies.length, activeSolids?.length ?? 0);

  // Identify whether a single body is currently soloed (so Save View applies specifically to that body!).
  const activeSoloBodyIdx = useMemo(() => {
    if (totalBodyCount === 0) return null;
    if (isolatedBodyIdx !== null) return isolatedBodyIdx;
    if (totalBodyCount === 1) return 0;
    const visibleBodies: number[] = [];
    for (let i = 0; i < totalBodyCount; i += 1) {
      if (!hiddenBodyIndices.has(i)) visibleBodies.push(i);
    }
    return visibleBodies.length === 1 ? visibleBodies[0]! : null;
  }, [totalBodyCount, isolatedBodyIdx, hiddenBodyIndices]);

  const bodyViewKeyFor = (bIdx: number): string => {
    const body = bodies[bIdx];
    const stableId = body?.name ? `${body.name}#${bIdx}` : `solid_${bIdx}`;
    return entry ? makeOrbitViewKey(entry.key, stableId) : '';
  };

  const activeOrbitViewKey = useMemo(() => {
    if (!entry) return null;
    if (activeSoloBodyIdx !== null) {
      const body = bodies[activeSoloBodyIdx];
      const stableId = body?.name ? `${body.name}#${activeSoloBodyIdx}` : `solid_${activeSoloBodyIdx}`;
      return makeOrbitViewKey(entry.key, stableId);
    }
    return makeOrbitViewKey(entry.key, null);
  }, [entry, activeSoloBodyIdx, bodies]);

  const activeSavedView = useMemo(
    () => (activeOrbitViewKey && savedViewKeys.has(activeOrbitViewKey) ? getSavedOrbitView(activeOrbitViewKey) : null),
    [activeOrbitViewKey, savedViewKeys],
  );

  const viewsNearlyEqual = (
    a: { pos: [number, number, number]; target: [number, number, number]; up: [number, number, number] },
    b: { pos: [number, number, number]; target: [number, number, number]; up: [number, number, number] },
  ): boolean => {
    const dPos = Math.hypot(a.pos[0] - b.pos[0], a.pos[1] - b.pos[1], a.pos[2] - b.pos[2]);
    const dTgt = Math.hypot(a.target[0] - b.target[0], a.target[1] - b.target[1], a.target[2] - b.target[2]);
    const dUp = Math.hypot(a.up[0] - b.up[0], a.up[1] - b.up[1], a.up[2] - b.up[2]);
    return dPos < 0.08 && dTgt < 0.08 && dUp < 0.02;
  };

  /**
   * Smart per-body / per-design Save View toggle:
   * - If no view is saved yet -> saves current orbit view.
   * - If a view is saved AND the user orbited to a new angle -> overwrites with the new angle.
   * - If a view is saved AND the camera is still at that saved angle -> reverts back to the original default!
   */
  const handleToggleOrSaveOrbitView = (targetKey: string | null, bodyIdxForThumb: number | null) => {
    if (!targetKey || !cameraApiRef.current) return;
    const current = cameraApiRef.current.getView();
    if (!current) return;
    const existing = getSavedOrbitView(targetKey);
    if (existing && viewsNearlyEqual(existing, current)) {
      clearSavedOrbitView(targetKey);
      setSavedViewKeys(listSavedOrbitViewKeys());
      cameraApiRef.current.reframeDefault();
      // Restore default generated thumbnail for this solo body if applicable
      if (entry && bodyIdxForThumb !== null && activeSolids) {
        const sIdx = bodySolidIndices[bodyIdxForThumb] ?? bodyIdxForThumb;
        const solid = activeSolids[sIdx];
        if (solid) {
          const url = renderSolidThumbDataUrl(solid);
          if (url) setBodyThumbs((prev) => ({ ...prev, [`${entry.key}:${sIdx}`]: url }));
        }
      }
      return;
    }

    saveOrbitView(targetKey, current);
    setSavedViewKeys(listSavedOrbitViewKeys());
    setJustSavedView(true);
    window.setTimeout(() => setJustSavedView(false), 1400);

    // Refresh the solo body's mini card thumbnail from the live 3D canvas
    if (entry && bodyIdxForThumb !== null && canvasRef.current) {
      try {
        const sIdx = bodySolidIndices[bodyIdxForThumb] ?? bodyIdxForThumb;
        const dataUrl = canvasRef.current.toDataURL('image/png');
        if (dataUrl && dataUrl.startsWith('data:image/')) {
          setBodyThumbs((prev) => ({ ...prev, [`${entry.key}:${sIdx}`]: dataUrl }));
        }
      } catch {
        // ignore canvas errors
      }
    }
  };

  const handleRevertOrbitView = (targetKey: string | null, bodyIdxForThumb: number | null) => {
    if (!targetKey) return;
    clearSavedOrbitView(targetKey);
    setSavedViewKeys(listSavedOrbitViewKeys());
    if (targetKey === activeOrbitViewKey) {
      cameraApiRef.current?.reframeDefault();
    }
    if (entry && bodyIdxForThumb !== null && activeSolids) {
      const sIdx = bodySolidIndices[bodyIdxForThumb] ?? bodyIdxForThumb;
      const solid = activeSolids[sIdx];
      if (solid) {
        const url = renderSolidThumbDataUrl(solid);
        if (url) setBodyThumbs((prev) => ({ ...prev, [`${entry.key}:${sIdx}`]: url }));
      }
    }
  };

  /** Capture the exact live 3D viewport angle as the permanent cover thumbnail (shown in left bar & Gallery). */
  const handleSaveCoverFromLiveView = async () => {
    if (!entry) return;
    const srcCanvas = canvasRef.current;
    if (srcCanvas && srcCanvas.width > 0 && srcCanvas.height > 0) {
      try {
        const outW = 480;
        const outH = 300;
        const off = document.createElement('canvas');
        off.width = outW;
        off.height = outH;
        const ctx = off.getContext('2d');
        if (ctx) {
          const srcAspect = srcCanvas.width / srcCanvas.height;
          const dstAspect = outW / outH;
          let sx = 0, sy = 0, sw = srcCanvas.width, sh = srcCanvas.height;
          if (srcAspect > dstAspect) {
            sw = Math.round(srcCanvas.height * dstAspect);
            sx = Math.round((srcCanvas.width - sw) / 2);
          } else {
            sh = Math.round(srcCanvas.width / dstAspect);
            sy = Math.round((srcCanvas.height - sh) / 2);
          }
          ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
          const blob = await new Promise<Blob | null>((resolve) =>
            off.toBlob((b) => resolve(b), 'image/png'),
          );
          if (blob) {
            await saveThumbnail(entry.key, blob);
            setJustSavedCover(true);
            window.setTimeout(() => setJustSavedCover(false), 1500);
            return;
          }
        }
      } catch {
        // fall through to headless capture
      }
    }
    await handleCaptureThumb();
    setJustSavedCover(true);
    window.setTimeout(() => setJustSavedCover(false), 1500);
  };

  /** Click a body card -> solo & center THAT body right in the middle of the 3D view (or click again to show all). */
  const handleSoloBody = (bIdx: number) => {
    const sIdx = bodySolidIndices[bIdx] ?? bIdx;
    const isAlreadySolo =
      isolatedBodyIdx === bIdx ||
      (totalBodyCount > 1 &&
        !hiddenBodyIndices.has(bIdx) &&
        hiddenBodyIndices.size === totalBodyCount - 1);

    if (isAlreadySolo) {
      // Clicking the already-soloed body returns to showing all bodies, re-centered.
      setIsolatedBodyIdx(null);
      setHiddenBodyIndices(new Set());
      setSelectedBodyIdx(null);
      if (entry && activeSolids) {
        const missing: number[] = [];
        for (let i = 0; i < activeSolids.length; i += 1) {
          if (!tessellatedSet.has(i)) missing.push(i);
        }
        if (missing.length > 0) void ensureSolidsTessellated(entry.key, missing);
      }
      setFrameVersion((v) => v + 1);
      return;
    }

    // Show ONLY this body cleanly (normal material, no orange ghost) and center orbit on it.
    setIsolatedBodyIdx(null);
    const nextHidden = new Set<number>();
    for (let i = 0; i < totalBodyCount; i += 1) {
      if (i !== bIdx) nextHidden.add(i);
    }
    setHiddenBodyIndices(nextHidden);
    setSelectedBodyIdx(null);
    if (entry && !tessellatedSet.has(sIdx)) {
      void ensureSolidsTessellated(entry.key, [sIdx]);
    }
    setFrameVersion((v) => v + 1);
  };

  /** Eye button or Shift+Click -> add/remove a body alongside other visible bodies and re-center orbit on all visible bodies. */
  const handleToggleBodyVisible = (bIdx: number) => {
    const sIdx = bodySolidIndices[bIdx] ?? bIdx;
    const baseHidden = new Set<number>();
    if (isolatedBodyIdx !== null) {
      for (let i = 0; i < totalBodyCount; i += 1) {
        if (i !== isolatedBodyIdx) baseHidden.add(i);
      }
      setIsolatedBodyIdx(null);
    } else {
      hiddenBodyIndices.forEach((i) => baseHidden.add(i));
    }

    if (baseHidden.has(bIdx)) {
      baseHidden.delete(bIdx);
      if (entry && !tessellatedSet.has(sIdx)) {
        void ensureSolidsTessellated(entry.key, [sIdx]);
      }
    } else {
      // Keep at least one body visible if user hides everything? Allow hiding, user can click Show All.
      baseHidden.add(bIdx);
    }
    setHiddenBodyIndices(baseHidden);
    setSelectedBodyIdx(null);
    setFrameVersion((v) => v + 1);
  };

  const handleShowAllBodies = () => {
    setIsolatedBodyIdx(null);
    setHiddenBodyIndices(new Set());
    setSelectedBodyIdx(null);
    if (entry && activeSolids) {
      const missing: number[] = [];
      for (let i = 0; i < activeSolids.length; i += 1) {
        if (!tessellatedSet.has(i)) missing.push(i);
      }
      if (missing.length > 0) void ensureSolidsTessellated(entry.key, missing);
    }
    setFrameVersion((v) => v + 1);
  };

  const handleCaptureThumb = async () => {
    if (!entry || !activeSolids || activeSolids.length === 0) return;
    const visible = activeSolids.filter((_, idx) => !hiddenSolidIndices.has(idx));
    const blob = await renderSolidsToPngBlob(visible.length > 0 ? visible : activeSolids);
    if (blob) await saveThumbnail(entry.key, blob);
  };

  const startResizeDeck = (e: React.PointerEvent) => {
    e.preventDefault();
    if (deckDock === 'right') {
      const startX = e.clientX;
      const startW = deckWidth;
      let latest = startW;
      const onMove = (ev: PointerEvent) => {
        latest = Math.max(240, Math.min(540, startW - (ev.clientX - startX)));
        setDeckWidth(latest);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        try {
          window.localStorage.setItem('kerno.fusionLib.v2.deckWidth', String(Math.round(latest)));
        } catch {
          // ignore
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      return;
    }
    const startY = e.clientY;
    const startH = deckHeight;
    let latest = startH;
    const onMove = (ev: PointerEvent) => {
      latest = Math.max(120, Math.min(480, startH - (ev.clientY - startY)));
      setDeckHeight(latest);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try {
        window.localStorage.setItem('kerno.fusionLib.v2.deckHeight', String(Math.round(latest)));
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  if (!entry || !status) {
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          color: cssVar('text-muted'),
          background: cssVar('app-bg'),
          padding: 24,
          textAlign: 'center',
        }}
      >
        <Box size={40} style={{ opacity: 0.35 }} />
        <div style={{ fontSize: 14, fontWeight: 600, color: cssVar('text') }}>
          Select a design to inspect
        </div>
        <div style={{ fontSize: 12, maxWidth: 340, lineHeight: 1.5 }}>
          Click any card or use ↑ / ↓ arrow keys to flip through designs, preview 3D solids, and inspect 2D sketches.
        </div>
      </div>
    );
  }

  const solidCardsCount = Math.max(bodies.length, activeSolids?.length ?? 0);
  const canOpenStep = status.hasStep;
  const canWalk = status.hasDump || connected;
  const soloBodyLabel =
    activeSoloBodyIdx !== null
      ? bodies[activeSoloBodyIdx]?.name || `Body ${activeSoloBodyIdx + 1}`
      : null;

  const inspectorHeader = (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        padding: '9px 14px',
        borderBottom: `1px solid ${cssVar('border')}`,
        background: cssVar('surface'),
        flexWrap: 'wrap',
        flex: 'none',
      }}
    >
      <div style={{ minWidth: 0, flex: '1 1 200px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <h2
            title={entry.name}
            style={{
              margin: 0,
              fontSize: 15.5,
              fontWeight: 700,
              color: cssVar('text'),
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {entry.name}
          </h2>
          <button
            type="button"
            style={iconBtnStyle}
            disabled={!connected || isJobRunning}
            title={connected ? `Open "${entry.name}" in Fusion 360` : 'Connect Fusion Bridge to open in Fusion'}
            onClick={() => void openInFusionApp(entry.key)}
          >
            <ExternalLink size={12} />
          </button>
        </div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            marginTop: 3,
            flexWrap: 'wrap',
            fontSize: 11,
            color: cssVar('text-muted'),
          }}
        >
          <StatusBadges status={status} />
          <span>
            {entry.folderPath || entry.project || 'Fusion 360'}
            {entry.version ? ` · v${entry.version}` : ''}
            {entry.updated ? ` · ${formatShortDate(entry.updated)}` : ''}
          </span>
        </div>
      </div>

      {/* Single Consolidated Action Group */}
      <div
        style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Incomplete Resume Banner Button */}
        {status.incomplete && (
          <button
            type="button"
            disabled={isJobRunning || Boolean(cloudSyncJob?.active)}
            onClick={() => void resumeIncompleteImport(entry.key)}
            title={status.incompleteReasons.join(' · ')}
            style={{
              ...btnStyle(false),
              borderColor: 'rgba(245, 158, 11, 0.45)',
              color: '#f59e0b',
            }}
          >
            <RotateCcw size={13} />
            {status.incompleteActionLabel || 'Finish Sync'}
          </button>
        )}

        {/* Smart Missing Backup / Dump Action */}
        {!status.hasBackup ? (
          <button
            type="button"
            style={btnStyle(true)}
            disabled={isJobRunning || !connected}
            title={
              connected
                ? 'Fast backup: grabs STEP + F3D + instant 3D preview & thumbnail (skips slow timeline walk)'
                : 'Connect Fusion Bridge to back up this design'
            }
            onClick={() =>
              void exportKeys([entry.key], {
                formats: ['step', 'f3d'],
                walkTimeline: false,
                overwrite: false,
              })
            }
          >
            <Download size={13} />
            Back Up (Fast)
          </button>
        ) : (!status.hasDump || status.dumpOutdated) && (
          <button
            type="button"
            style={btnStyle(false)}
            disabled={isJobRunning || !connected}
            title={
              connected
                ? 'Pull parametric timeline & sketches only (skips re-exporting STEP & F3D)'
                : 'Connect Fusion Bridge to pull timeline dump'
            }
            onClick={() =>
              void exportKeys([entry.key], {
                formats: [],
                walkTimeline: true,
                overwrite: status.dumpOutdated,
              })
            }
          >
            <GitBranch size={13} />
            {status.dumpOutdated ? 'Update Dump' : 'Pull Dump'}
          </button>
        )}

        {/* Primary Open Split Button */}
        {(canOpenStep || status.hasDump) && (
          <div style={{ position: 'relative', display: 'inline-flex' }}>
            <button
              type="button"
              style={{
                ...btnStyle(true),
                borderTopRightRadius: 0,
                borderBottomRightRadius: 0,
                borderRight: 'none',
              }}
              onClick={() => {
                if (canOpenStep) {
                  void createNewDesignWithVisible(
                    entry.key,
                    hasHiddenBodies ? visibleSolidIndices : undefined,
                  );
                } else {
                  void openInFusionImport(entry.key);
                }
              }}
            >
              <Plus size={13} />
              {canOpenStep
                ? hasHiddenBodies && activeSolids && visibleSolidIndices
                  ? `Open Visible (${visibleSolidIndices.length}/${activeSolids.length})`
                  : 'Open in Kerno'
                : 'Walk Timeline'}
            </button>
            <button
              type="button"
              aria-label="More open options"
              style={{
                ...btnStyle(true),
                padding: '0 7px',
                borderTopLeftRadius: 0,
                borderBottomLeftRadius: 0,
              }}
              onClick={() => {
                setMoreMenuOpen(false);
                setOpenMenuOpen((v) => !v);
              }}
            >
              <ChevronDown size={13} />
            </button>
            {openMenuOpen && (
              <div
                role="menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 4px)',
                  right: 0,
                  zIndex: 40,
                  minWidth: 225,
                  padding: 4,
                  borderRadius: 9,
                  border: `1px solid ${cssVar('border-strong')}`,
                  background: cssVar('surface-solid'),
                  boxShadow: '0 10px 28px rgba(0,0,0,0.38)',
                }}
              >
                {canOpenStep && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      style={menuItemStyle()}
                      onClick={() => {
                        setOpenMenuOpen(false);
                        void createNewDesignWithVisible(entry.key, undefined);
                      }}
                    >
                      <Plus size={13} />
                      Open All Bodies in New Design
                    </button>
                    {hasHiddenBodies && (
                      <button
                        type="button"
                        role="menuitem"
                        style={menuItemStyle()}
                        onClick={() => {
                          setOpenMenuOpen(false);
                          void createNewDesignWithVisible(entry.key, visibleSolidIndices);
                        }}
                      >
                        <Eye size={13} />
                        Open Visible Bodies Only
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      style={menuItemStyle()}
                      onClick={() => {
                        setOpenMenuOpen(false);
                        void insertStepIntoWorkspace(
                          entry.key,
                          hasHiddenBodies ? visibleSolidIndices : undefined,
                        );
                      }}
                    >
                      <Layers size={13} />
                      Insert into Current Design
                    </button>
                  </>
                )}
                {canWalk && (
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isJobRunning && !status.hasDump}
                    style={menuItemStyle()}
                    onClick={() => {
                      setOpenMenuOpen(false);
                      void openInFusionImport(entry.key);
                    }}
                  >
                    <GitBranch size={13} />
                    {status.hasDump ? 'Walk Parametric Timeline (Sketch Walker)' : 'Pull & Walk Timeline'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Overflow Menu */}
        <div style={{ position: 'relative' }}>
          <button
            type="button"
            aria-label="More actions"
            style={{ ...btnStyle(false), padding: '0 8px' }}
            onClick={() => {
              setOpenMenuOpen(false);
              setMoreMenuOpen((v) => !v);
            }}
          >
            <MoreHorizontal size={14} />
          </button>
          {moreMenuOpen && (
            <div
              role="menu"
              style={{
                position: 'absolute',
                top: 'calc(100% + 4px)',
                right: 0,
                zIndex: 40,
                minWidth: 215,
                padding: 4,
                borderRadius: 9,
                border: `1px solid ${cssVar('border-strong')}`,
                background: cssVar('surface-solid'),
                boxShadow: '0 10px 28px rgba(0,0,0,0.38)',
              }}
            >
              {connected && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={isJobRunning}
                    style={menuItemStyle()}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void exportKeys([entry.key], {
                        formats: formats.length > 0 ? formats : ['step', 'f3d'],
                        walkTimeline: true,
                        overwrite: true,
                      });
                    }}
                  >
                    <RefreshCw size={13} />
                    Re-export Backup + Dump
                  </button>
                  {!status.hasF3d && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={isJobRunning}
                      style={menuItemStyle()}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void exportKeys([entry.key], {
                          formats: ['f3d'],
                          walkTimeline: false,
                          overwrite: false,
                        });
                      }}
                    >
                      <Download size={13} />
                      Pull .F3D Backup Only
                    </button>
                  )}
                </>
              )}
                {activeSolids && activeSolids.length > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  style={menuItemStyle()}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void handleSaveCoverFromLiveView();
                  }}
                >
                  <Camera size={13} />
                  Set Cover Image from Current 3D View
                </button>
              )}
              {status.hasStep && (
                <button
                  type="button"
                  role="menuitem"
                  style={menuItemStyle()}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void downloadFile(entry.key, 'model.step');
                  }}
                >
                  <Download size={13} />
                  Download .STEP
                </button>
              )}
              {status.hasF3d && (
                <button
                  type="button"
                  role="menuitem"
                  style={menuItemStyle()}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void downloadFile(entry.key, 'model.f3d');
                  }}
                >
                  <Download size={13} />
                  Download .F3D
                </button>
              )}
              {files.length > 1 && (
                <button
                  type="button"
                  role="menuitem"
                  style={menuItemStyle()}
                  onClick={() => {
                    setMoreMenuOpen(false);
                    void downloadAllDesignFiles(entry.key);
                  }}
                >
                  <Download size={13} />
                  Download All Files ({files.length})
                </button>
              )}
              {isProCloud && (
                <>
                  <div style={{ height: 1, background: cssVar('border'), margin: '4px 6px' }} />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={Boolean(cloudSyncJob?.active)}
                    style={menuItemStyle()}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void syncKeysToCloud([entry.key]);
                    }}
                  >
                    <Upload size={13} />
                    Upload to Cloud Vault
                  </button>
                  {cloudDesign && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={Boolean(cloudSyncJob?.active)}
                      style={menuItemStyle()}
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void downloadKeysFromCloud([entry.key]);
                      }}
                    >
                      <Cloud size={13} />
                      Download from Cloud Vault
                    </button>
                  )}
                </>
              )}
              {(status.hasBackup || status.hasDump) && (
                <>
                  <div style={{ height: 1, background: cssVar('border'), margin: '4px 6px' }} />
                  <button
                    type="button"
                    role="menuitem"
                    style={menuItemStyle()}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void deleteDesigns([entry.key]);
                    }}
                  >
                    <Trash2 size={13} />
                    Delete Local Files Only
                  </button>
                </>
              )}
              <div style={{ height: 1, background: cssVar('border'), margin: '4px 6px' }} />
              <button
                type="button"
                role="menuitem"
                style={menuItemStyle(true)}
                onClick={() => {
                  setMoreMenuOpen(false);
                  void removeDesignsFromLibrary([entry.key]);
                }}
              >
                <Trash2 size={13} />
                Remove from Library
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: deckDock === 'right' ? 'row' : 'column',
        background: cssVar('app-bg'),
        overflow: 'hidden',
      }}
    >
      {/* Left/Center Column: Header + Big 3D Preview (header sits right above 3D so Right Deck rises to the top!) */}
      <div
        style={{
          flex: 1,
          minWidth: 240,
          minHeight: 160,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {inspectorHeader}

      {/* Main Interactive 3D Preview Area */}
      <div
        style={{
          flex: 1,
          minHeight: 160,
          minWidth: 220,
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {previewLoading && (!activeSolids || activeSolids.length === 0) ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              color: cssVar('text-muted'),
              padding: 20,
            }}
          >
            <Loader2 size={26} style={{ color: cssVar('accent'), animation: 'kerno-flib-spin 1s linear infinite' }} />
            <div style={{ fontSize: 13, color: cssVar('text') }}>
              {previewProgress
                ? `${previewProgress.phase === 'parsing' ? 'Parsing STEP' : 'Loading 3D preview'}${previewProgress.total > 0 ? ` (${previewProgress.done}/${previewProgress.total})` : ''}${previewProgress.currentName ? ` · ${previewProgress.currentName}` : ''}`
                : 'Loading 3D preview…'}
            </div>
            <button type="button" style={btnStyle(false)} onClick={() => cancelPreview()}>
              Cancel
            </button>
          </div>
        ) : activeSolids && activeSolids.length > 0 ? (
          <>
            <Part3dPreview
              solids={activeSolids}
              designKey={entry.key}
              canvasRef={canvasRef}
              fillHeight
              highlightedSolidIndex={highlightedSolidIndex}
              hiddenSolidIndices={hiddenSolidIndices}
              frameVersion={frameVersion}
              savedView={activeSavedView}
              cameraApiRef={cameraApiRef}
              onSelectSolid={(solidIdx) => {
                if (solidIdx === null) {
                  setSelectedBodyIdx(null);
                  return;
                }
                const bIdx = bodySolidIndices.indexOf(solidIdx);
                const resolved = bIdx >= 0 ? bIdx : solidIdx;
                setSelectedBodyIdx(resolved);
                setDeckTab('solids');
                bodyCardRefs.current[resolved]?.scrollIntoView({
                  block: 'nearest',
                  inline: 'nearest',
                  behavior: 'smooth',
                });
              }}
            />
            {previewLoading && previewProgress && (
              <div
                style={{
                  position: 'absolute',
                  top: 10,
                  left: 10,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '5px 10px',
                  borderRadius: 8,
                  background: 'rgba(16, 17, 20, 0.84)',
                  border: `1px solid ${cssVar('border-strong')}`,
                  color: '#f3f4f6',
                  fontSize: 11.5,
                  backdropFilter: 'blur(6px)',
                }}
              >
                <Loader2 size={13} style={{ color: cssVar('accent'), animation: 'kerno-flib-spin 1s linear infinite' }} />
                <span>
                  {previewProgress.phase === 'parsing' ? 'Parsing STEP' : 'Rendering solids'}
                  {previewProgress.total > 0 ? ` (${previewProgress.done}/${previewProgress.total})` : ''}
                  {previewProgress.currentName ? ` · ${previewProgress.currentName}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => cancelPreview()}
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: cssVar('accent'),
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                    padding: 0,
                  }}
                >
                  Stop
                </button>
              </div>
            )}
            <div
              style={{
                position: 'absolute',
                top: 10,
                right: 10,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                flexWrap: 'wrap',
                justifyContent: 'flex-end',
              }}
            >
              <button
                type="button"
                title="Re-center camera & orbit pivot on visible solids"
                style={{
                  ...btnStyle(false),
                  height: 26,
                  fontSize: 11,
                  background: 'rgba(16, 17, 20, 0.82)',
                  color: '#f3f4f6',
                  backdropFilter: 'blur(6px)',
                }}
                onClick={() => cameraApiRef.current?.reframeDefault()}
              >
                <Crosshair size={12} />
                Center
              </button>
              {hasHiddenBodies && (
                <button
                  type="button"
                  style={{
                    ...btnStyle(true),
                    height: 26,
                    fontSize: 11,
                    background: 'rgba(16, 17, 20, 0.86)',
                    backdropFilter: 'blur(6px)',
                  }}
                  onClick={handleShowAllBodies}
                >
                  <Eye size={12} />
                  Show All ({solidCardsCount})
                </button>
              )}
              {selectedBodyIdx !== null && (
                <button
                  type="button"
                  style={{
                    ...btnStyle(false),
                    height: 26,
                    fontSize: 11,
                    background: 'rgba(16, 17, 20, 0.82)',
                    color: '#f3f4f6',
                    backdropFilter: 'blur(6px)',
                  }}
                  onClick={() => setSelectedBodyIdx(null)}
                >
                  Clear highlight
                </button>
              )}
            </div>
          </>
        ) : previewError ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              color: cssVar('danger'),
              padding: 20,
              textAlign: 'center',
              fontSize: 12.5,
            }}
          >
            <AlertTriangle size={24} />
            <div style={{ maxWidth: 420 }}>{previewError}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {!connected && (
                <button
                  type="button"
                  style={btnStyle(true)}
                  onClick={() => void connect().then((ok) => { if (ok) void selectDesign(entry.key); })}
                >
                  <Plug size={13} />
                  Reconnect Bridge
                </button>
              )}
              {status.hasStep && (
                <button
                  type="button"
                  style={btnStyle(false)}
                  onClick={() => void downloadFile(entry.key, 'model.step')}
                >
                  <Download size={13} />
                  Download .STEP
                </button>
              )}
            </div>
          </div>
        ) : (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              padding: 24,
              color: cssVar('text-muted'),
              textAlign: 'center',
            }}
          >
            <Box size={40} style={{ opacity: 0.36 }} />
            <div style={{ fontSize: 13.5, fontWeight: 600, color: cssVar('text') }}>
              {status.cloudOnly ? 'Stored in Cloud Vault' : 'Not backed up locally yet'}
            </div>
            <div style={{ fontSize: 12, maxWidth: 380, lineHeight: 1.5 }}>
              {status.cloudOnly
                ? 'Download from Cloud Vault to inspect 3D solids and open this design in Kerno.'
                : 'Run a fast backup to grab STEP + F3D + instant per-body 3D preview and thumbnail — without waiting on a timeline walk.'}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              {status.cloudOnly && isProCloud ? (
                <button
                  type="button"
                  style={btnStyle(true)}
                  disabled={Boolean(cloudSyncJob?.active)}
                  onClick={() => void downloadKeysFromCloud([entry.key])}
                >
                  <Cloud size={14} />
                  Download from Cloud
                </button>
              ) : connected ? (
                <>
                  <button
                    type="button"
                    style={btnStyle(true)}
                    disabled={isJobRunning}
                    onClick={() =>
                      void exportKeys([entry.key], {
                        formats: ['step', 'f3d'],
                        walkTimeline: false,
                        overwrite: true,
                      })
                    }
                  >
                    <Play size={13} />
                    Fast Backup (STEP + F3D)
                  </button>
                  <button
                    type="button"
                    style={btnStyle(false)}
                    disabled={isJobRunning}
                    onClick={() =>
                      void exportKeys([entry.key], {
                        formats: ['step', 'f3d'],
                        walkTimeline: true,
                        overwrite: true,
                      })
                    }
                  >
                    <GitBranch size={13} />
                    Backup + Full Dump
                  </button>
                </>
              ) : (
                <button type="button" style={btnStyle(true)} onClick={onOpenBackupDrawer}>
                  <Plug size={13} />
                  Connect Fusion Bridge
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      </div>

      {/* Resizer between 3D Preview and At-a-Glance Deck (Right or Bottom) */}
      <div
        onPointerDown={startResizeDeck}
        title="Drag to resize solids & sketches panel"
        style={
          deckDock === 'right'
            ? {
                width: 6,
                cursor: 'col-resize',
                borderLeft: `1px solid ${cssVar('border')}`,
                borderRight: `1px solid ${cssVar('border')}`,
                background: cssVar('surface'),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flex: 'none',
              }
            : {
                height: 6,
                cursor: 'ns-resize',
                borderTop: `1px solid ${cssVar('border')}`,
                background: cssVar('surface'),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flex: 'none',
              }
        }
      >
        <div
          style={
            deckDock === 'right'
              ? { width: 2, height: 38, borderRadius: 2, background: cssVar('border-strong') }
              : { width: 38, height: 2, borderRadius: 2, background: cssVar('border-strong') }
          }
        />
      </div>

      {/* At-a-Glance Deck: Solids | Sketches | Parameters | Files (Right or Bottom) */}
      <div
        style={{
          ...(deckDock === 'right'
            ? { width: deckWidth, minWidth: 240, height: '100%' }
            : { height: deckHeight, minHeight: 120, width: '100%' }),
          display: 'flex',
          flexDirection: 'column',
          background: cssVar('surface'),
          flex: 'none',
          minHeight: 0,
        }}
      >
        {/* Deck Tab Strip — always fits cleanly on ONE tight row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 4,
            padding: '6px 8px',
            borderBottom: `1px solid ${cssVar('border')}`,
            flex: 'none',
            minWidth: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0, overflow: 'hidden' }}>
            {(
              [
                { id: 'solids' as const, label: 'Solids', count: solidCardsCount, icon: <Layers size={11} /> },
                { id: 'sketches' as const, label: 'Sketches', count: entry.sketchCount || 0, icon: <PenTool size={11} /> },
                { id: 'params' as const, label: 'Params', count: params.length, icon: <Sliders size={11} /> },
                { id: 'files' as const, label: 'Files', count: files.length, icon: <FileCode2 size={11} /> },
              ]
            ).map((tab) => {
              const active = deckTab === tab.id;
              const compactRight = deckDock === 'right';
              return (
                <button
                  key={tab.id}
                  type="button"
                  title={`${tab.label} (${tab.count})`}
                  onClick={() => setDeckTab(tab.id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 3,
                    height: 25,
                    padding: compactRight ? '0 6px' : '0 8px',
                    borderRadius: 6,
                    border: `1px solid ${active ? cssVar('accent-border-strong') : 'transparent'}`,
                    background: active ? cssVar('accent-soft') : 'transparent',
                    color: active ? cssVar('accent') : cssVar('text-muted'),
                    fontSize: 10.5,
                    fontWeight: active ? 650 : 500,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    flex: 'none',
                  }}
                >
                  {tab.icon}
                  {(!compactRight || active || tab.id === 'solids' || tab.id === 'sketches') && (
                    <span>{tab.label}</span>
                  )}
                  <span style={{ opacity: 0.72, fontSize: 10 }}>{tab.count}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            title={deckDock === 'right' ? 'Dock panel to bottom' : 'Dock panel to right side'}
            onClick={() => setDeckDock((d) => (d === 'right' ? 'bottom' : 'right'))}
            style={{ ...iconBtnStyle, width: 24, height: 24 }}
          >
            {deckDock === 'right' ? <PanelBottom size={12} /> : <PanelRight size={12} />}
          </button>
        </div>

        {/* Solids Action Toolbar: Set Cover + Save View + Show All + Sort (zero filler text!) */}
        {deckTab === 'solids' && activeSolids && activeSolids.length > 0 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 5,
              padding: '5px 8px',
              borderBottom: `1px solid ${cssVar('border')}`,
              background: cssVar('section-bg'),
              flex: 'none',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
              <button
                type="button"
                title="Save the current 3D viewport angle as this design's cover image in the left bar & Gallery"
                onClick={() => void handleSaveCoverFromLiveView()}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 23,
                  padding: '0 7px',
                  borderRadius: 5,
                  border: `1px solid ${justSavedCover ? cssVar('accent-border-strong') : cssVar('border')}`,
                  background: justSavedCover ? cssVar('accent-soft') : cssVar('surface-raised'),
                  color: justSavedCover ? cssVar('accent') : cssVar('text'),
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                <Camera size={11} />
                {justSavedCover ? 'Cover Saved' : 'Set Cover'}
              </button>
              <button
                type="button"
                title={
                  activeSavedView
                    ? `Orbit view saved for ${soloBodyLabel || 'this design'} — click after orbiting to update, or click at the saved angle to revert`
                    : `Save current orbit view permanently for ${soloBodyLabel || 'this design'}`
                }
                onClick={() => handleToggleOrSaveOrbitView(activeOrbitViewKey, activeSoloBodyIdx)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 23,
                  padding: '0 7px',
                  borderRadius: 5,
                  border: `1px solid ${activeSavedView || justSavedView ? cssVar('accent-border-strong') : cssVar('border')}`,
                  background: activeSavedView || justSavedView ? cssVar('accent-soft') : cssVar('surface-raised'),
                  color: activeSavedView || justSavedView ? cssVar('accent') : cssVar('text'),
                  fontSize: 10.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {activeSavedView || justSavedView ? <BookmarkCheck size={11} /> : <Bookmark size={11} />}
                {justSavedView ? 'Saved' : activeSavedView ? 'View' : 'Save View'}
              </button>
              {activeSavedView && (
                <button
                  type="button"
                  title="Revert orbit view to original default"
                  onClick={() => handleRevertOrbitView(activeOrbitViewKey, activeSoloBodyIdx)}
                  style={{ ...iconBtnStyle, width: 23, height: 23 }}
                >
                  <RotateCcw size={10} />
                </button>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flex: 'none' }}>
              {hasHiddenBodies && solidCardsCount > 1 && (
                <button
                  type="button"
                  onClick={handleShowAllBodies}
                  style={{
                    height: 23,
                    padding: '0 6px',
                    borderRadius: 5,
                    border: `1px solid ${cssVar('accent-border-strong')}`,
                    background: cssVar('accent-soft'),
                    color: cssVar('accent'),
                    fontSize: 10.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  All
                </button>
              )}
              {solidCardsCount > 1 && (
                <>
                  <ArrowDownUp size={11} style={{ color: cssVar('text-faint') }} />
                  <select
                    aria-label="Sort solids"
                    value={bodySort}
                    onChange={(e) => setBodySort(e.target.value as BodyListSort)}
                    style={{
                      height: 23,
                      padding: '0 5px',
                      borderRadius: 5,
                      border: `1px solid ${cssVar('border')}`,
                      background: cssVar('surface-solid'),
                      color: cssVar('text'),
                      fontSize: 10.5,
                    }}
                  >
                    <option value="default" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Order</option>
                    <option value="named-first" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Named</option>
                    <option value="name-asc" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>A–Z</option>
                    <option value="volume-desc" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Largest</option>
                    <option value="faces-desc" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>Complex</option>
                  </select>
                </>
              )}
            </div>
          </div>
        )}

        {/* Deck Content */}
        <div
          className="gcad-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            padding: '9px 10px',
          }}
        >
          {deckTab === 'solids' && (
            solidCardsCount === 0 ? (
              <div style={{ fontSize: 12, color: cssVar('text-muted'), padding: '8px 2px' }}>
                No solids recorded yet. Back up this design to see every body with its own mini 3D preview.
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns:
                    deckDock === 'right'
                      ? '1fr'
                      : 'repeat(auto-fill, minmax(210px, 1fr))',
                  gap: 7,
                }}
              >
                {(bodies.length > 0 ? sortedBodyIndices : activeSolids!.map((_, i) => i)).map((bIdx) => {
                  const body = bodies[bIdx];
                  const sIdx = bodySolidIndices[bIdx] ?? bIdx;
                  const bodyName = body?.name || `Body ${bIdx + 1}`;
                  const thumbUrl = bodyThumbs[`${entry.key}:${sIdx}`];
                  const isHidden = hiddenSolidIndices.has(sIdx);
                  const isVisible = !isHidden;
                  const isSolo =
                    isVisible &&
                    totalBodyCount > 1 &&
                    hiddenSolidIndices.size === totalBodyCount - 1;
                  const isPickedIn3D = selectedBodyIdx === bIdx && isVisible;
                  const size = body?.bboxMm?.size;
                  const dimStr = size
                    ? `${size[0].toFixed(1)} × ${size[1].toFixed(1)} × ${size[2].toFixed(1)} mm`
                    : body?.faceCount
                      ? `${body.faceCount} faces`
                      : '';

                  return (
                    <div
                      key={`${entry.key}-body-${bIdx}`}
                      ref={(el) => {
                        bodyCardRefs.current[bIdx] = el;
                      }}
                      title={
                        isSolo
                          ? 'Click to show all bodies · Eye to toggle'
                          : 'Click to view & center this body alone · Shift+Click or Eye to combine multiple bodies'
                      }
                      onClick={(e) => {
                        if (e.shiftKey || e.metaKey || e.ctrlKey) {
                          handleToggleBodyVisible(bIdx);
                        } else {
                          handleSoloBody(bIdx);
                        }
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'stretch',
                        gap: 0,
                        padding: 0,
                        borderRadius: 8,
                        border: `1px solid ${
                          isSolo || isPickedIn3D
                            ? cssVar('accent')
                            : isVisible && hasHiddenBodies
                              ? cssVar('accent-border-strong')
                              : cssVar('border')
                        }`,
                        background:
                          isSolo || isPickedIn3D
                            ? cssVar('accent-soft')
                            : cssVar('section-bg'),
                        opacity: isHidden ? 0.48 : 1,
                        cursor: 'pointer',
                        minWidth: 0,
                        overflow: 'hidden',
                      }}
                    >
                      {/* Full-height 3D solid thumbnail filling the card cleanly */}
                      <div
                        style={{
                          width: deckDock === 'right' ? 84 : 74,
                          minHeight: 74,
                          alignSelf: 'stretch',
                          borderRight: `1px solid ${cssVar('border')}`,
                          background: '#14161b',
                          overflow: 'hidden',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flex: 'none',
                        }}
                      >
                        {thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt=""
                            draggable={false}
                            style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                          />
                        ) : (
                          <Box size={22} style={{ color: cssVar('text-faint'), opacity: 0.45 }} />
                        )}
                      </div>

                      <div
                        style={{
                          flex: 1,
                          minWidth: 0,
                          padding: '7px 9px',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'center',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                          <div
                            title={bodyName}
                            style={{
                              fontSize: 12,
                              fontWeight: isSolo || isPickedIn3D ? 700 : 600,
                              color: isSolo || isPickedIn3D ? cssVar('accent') : cssVar('text'),
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            {bodyName}
                          </div>
                          {savedViewKeys.has(bodyViewKeyFor(bIdx)) && (
                            <span
                              title="Has a saved orbit view"
                              style={{ color: cssVar('accent'), display: 'inline-flex', flex: 'none' }}
                            >
                              <BookmarkCheck size={11} />
                            </span>
                          )}
                        </div>
                        {dimStr && (
                          <div
                            style={{
                              fontSize: 10.5,
                              color: cssVar('text-faint'),
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              marginTop: 1,
                            }}
                          >
                            {dimStr}
                          </div>
                        )}
                        <div
                          style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            title={
                              isHidden
                                ? 'Add this solid into the 3D view'
                                : 'Hide this solid from the 3D view'
                            }
                            onClick={() => handleToggleBodyVisible(bIdx)}
                            style={{
                              ...iconBtnStyle,
                              width: 22,
                              height: 22,
                              borderColor:
                                isVisible && hasHiddenBodies
                                  ? cssVar('accent-border-strong')
                                  : cssVar('border'),
                              color:
                                isVisible && hasHiddenBodies
                                  ? cssVar('accent')
                                  : cssVar('text-muted'),
                            }}
                          >
                            {isHidden ? <EyeOff size={11} /> : <Eye size={11} />}
                          </button>

                          {/* Per-body Save / Update / Revert Orbit View icon right on the body card */}
                          {(activeSoloBodyIdx === bIdx || savedViewKeys.has(bodyViewKeyFor(bIdx))) && (() => {
                            const bViewKey = bodyViewKeyFor(bIdx);
                            const hasSaved = savedViewKeys.has(bViewKey);
                            const isActiveSolo = activeSoloBodyIdx === bIdx;
                            return (
                              <button
                                type="button"
                                title={
                                  hasSaved
                                    ? isActiveSolo
                                      ? 'Saved orbit view — click after orbiting to save a new angle, or click again at the saved angle to revert to original'
                                      : 'Click to revert this body to its original default orbit view'
                                    : 'Save current orbit orientation permanently for this body'
                                }
                                onClick={() => {
                                  if (isActiveSolo) {
                                    handleToggleOrSaveOrbitView(bViewKey, bIdx);
                                  } else if (hasSaved) {
                                    handleRevertOrbitView(bViewKey, bIdx);
                                  }
                                }}
                                style={{
                                  ...iconBtnStyle,
                                  width: 22,
                                  height: 22,
                                  borderColor: hasSaved ? cssVar('accent-border-strong') : cssVar('border'),
                                  background: hasSaved ? cssVar('accent-soft') : cssVar('surface-raised'),
                                  color: hasSaved ? cssVar('accent') : cssVar('text-muted'),
                                }}
                              >
                                {hasSaved ? <BookmarkCheck size={11} /> : <Bookmark size={11} />}
                              </button>
                            );
                          })()}

                          {status.hasStep && (
                            <>
                              <button
                                type="button"
                                title={`Insert "${bodyName}" into current Kerno design`}
                                onClick={() => void insertBodyIntoWorkspace(entry.key, sIdx, bodyName)}
                                style={{ ...iconBtnStyle, width: 22, height: 22 }}
                              >
                                <Plus size={11} />
                              </button>
                              <button
                                type="button"
                                title={`Download "${bodyName}" as .STL`}
                                onClick={() => void downloadBodyFile(entry.key, sIdx, bodyName, 'stl')}
                                style={{
                                  ...iconBtnStyle,
                                  width: 'auto',
                                  height: 22,
                                  padding: '0 5px',
                                  fontSize: 9.5,
                                  fontWeight: 600,
                                }}
                              >
                                STL
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          )}

          {deckTab === 'sketches' && (
            status.hasDump ? (
              <FusionSketchesCard
                key={entry.key}
                designKey={entry.key}
                hasDump={entry.hasDump}
                hasManifest={entry.hasManifest}
                defaultOpen
                cardStyle={{
                  border: `1px solid ${cssVar('border')}`,
                  borderRadius: 8,
                  background: cssVar('section-bg'),
                }}
              />
            ) : (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: `1px solid ${cssVar('border')}`,
                  background: cssVar('section-bg'),
                  fontSize: 12,
                  color: cssVar('text-muted'),
                }}
              >
                <span>
                  2D sketch geometry comes from the parametric dump (`dump.json`). Pull the dump for this design to inspect all its sketches and walk its timeline.
                </span>
                {connected && (
                  <button
                    type="button"
                    style={btnStyle(true)}
                    disabled={isJobRunning}
                    onClick={() =>
                      void exportKeys([entry.key], {
                        formats: [],
                        walkTimeline: true,
                        overwrite: false,
                      })
                    }
                  >
                    <GitBranch size={13} />
                    Pull Dump
                  </button>
                )}
              </div>
            )
          )}

          {deckTab === 'params' && (
            params.length === 0 ? (
              <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
                No user parameters found in this design.
              </div>
            ) : (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                  gap: 6,
                }}
              >
                {params.map((p, idx) => (
                  <div
                    key={`${p.name}-${idx}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '6px 9px',
                      borderRadius: 7,
                      border: `1px solid ${cssVar('border')}`,
                      background: cssVar('section-bg'),
                      fontSize: 11.5,
                    }}
                  >
                    <span style={{ fontWeight: 600, color: cssVar('text') }}>{p.name}</span>
                    <span style={{ color: cssVar('accent'), fontFamily: 'monospace' }}>
                      {p.expression}
                    </span>
                  </div>
                ))}
              </div>
            )
          )}

          {deckTab === 'files' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {files.length === 0 ? (
                <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
                  No local files archived for this design yet.
                </div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {files.map((f) => (
                    <button
                      key={f.filename}
                      type="button"
                      onClick={() => void downloadFile(entry.key, f.filename)}
                      style={{
                        ...btnStyle(false),
                        height: 28,
                        fontSize: 11.5,
                      }}
                    >
                      <Download size={12} />
                      <span>{f.filename}</span>
                      <span style={{ color: cssVar('text-faint') }}>{formatBytes(f.size)}</span>
                    </button>
                  ))}
                </div>
              )}
              {entry.lastError && (
                <div
                  style={{
                    padding: '7px 10px',
                    borderRadius: 7,
                    border: `1px solid ${cssVar('danger-border')}`,
                    background: cssVar('danger-bg'),
                    color: cssVar('danger'),
                    fontSize: 11.5,
                  }}
                >
                  Last error: {entry.lastError}
                </div>
              )}
              {entry.warnings && entry.warnings.length > 0 && (
                <div
                  style={{
                    padding: '7px 10px',
                    borderRadius: 7,
                    border: '1px solid rgba(245, 158, 11, 0.36)',
                    background: 'rgba(245, 158, 11, 0.08)',
                    color: '#f59e0b',
                    fontSize: 11.5,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  {entry.warnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
