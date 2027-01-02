/**
 * Dedicated Asset Library page:
 * - Unlimited local OPFS storage for SVGs, raster images, and reusable 3D parts
 * - Staged import preview for SVG / image / STEP CAD files (zero double-work for STEP)
 * - Non-destructive SVG simplification & variant versioning (original is always preserved)
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { Part3dPreview } from './PartPreviewCanvas';
import {
  Box,
  Check,
  Cloud,
  CloudOff,
  CloudUpload,
  Copy,
  Download,
  FileCode2,
  FolderUp,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  List,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useT } from '../i18n';
import { useCloudStore } from '../cloud/cloudStore';
import { formatBytes, type CloudAssetSummary } from '../cloud/plans';
import type { AssetKind, AssetSummary } from '../core/io/assetLibrary';
import { downloadBytes, IMPORT_ACCEPT_ATTR, sanitizeFileName } from '../core/io/fileActions';
import { analyzeSvgPolylines, simplifySvgDocument, type SvgPolyline } from '../core/io/svgImport';
import type { PreviewProgressInfo } from '../kernel/previewClient';
import type { TessellatedSolid } from '../kernel/adapter';
import { useAssetStore, type AssetFilter, type StagedImport } from '../session/assetStore';
import { MenuItem, menuDividerStyle, menuPanelStyle } from './Menu';
import { AssetsIcon } from './menuChromeIcons';
import { registerPaletteAction } from './paletteActions';
import { useSettingsStore } from './settingsStore';
import { SvgVectorEditor } from './SvgVectorEditor';
import { cssVar } from './theme';

function exportSvgTextToFile(name: string, svgText: string): void {
  const stem = sanitizeFileName(name.replace(/\.svg$/i, ''), 'asset');
  const filename = stem.toLowerCase().endsWith('.svg') ? stem : `${stem}.svg`;
  downloadBytes(new TextEncoder().encode(svgText), filename, 'image/svg+xml');
}

registerPaletteAction({
  id: 'assets',
  label: 'Assets',
  section: 'File',
  keywords: ['assets', 'asset', 'library', 'svg', 'image', 'png', 'jpg', 'parts', 'screws', 'hardware'],
  icon: <AssetsIcon size={15} />,
  run: () => useAssetStore.getState().openPage(),
});

registerPaletteAction({
  id: 'import',
  label: 'Import…',
  section: 'File',
  keywords: ['import', 'upload', 'open', 'svg', 'image', 'png', 'jpg', 'step', 'stp', 'stl', 'krno', 'kerno', 'gcad', 'file'],
  icon: <FolderUp size={15} />,
  run: () => useSettingsStore.getState().openSettings('import-export', 'import'),
});

function SolidCubeIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <polygon points="8,1.5 14,4.7 8,7.9 2,4.7" fill="currentColor" fillOpacity={0.95} />
      <polygon points="2,5.3 7.6,8.3 7.6,14.5 2,11.4" fill="currentColor" fillOpacity={0.62} />
      <polygon points="14,5.3 8.4,8.3 8.4,14.5 14,11.4" fill="currentColor" fillOpacity={0.42} />
    </svg>
  );
}

const FILTER_TABS: {
  id: AssetFilter;
  labelKey: 'paf.assets.filterAll' | 'paf.assets.filterSvg' | 'paf.assets.filterImages' | 'paf.assets.filterPart';
  titleKey: 'paf.assets.filterAllTitle' | 'paf.assets.filterSvgTitle' | 'paf.assets.filterImages' | 'paf.assets.filterPartTitle';
}[] = [
  { id: 'all', labelKey: 'paf.assets.filterAll', titleKey: 'paf.assets.filterAllTitle' },
  { id: 'svg', labelKey: 'paf.assets.filterSvg', titleKey: 'paf.assets.filterSvgTitle' },
  { id: 'image', labelKey: 'paf.assets.filterImages', titleKey: 'paf.assets.filterImages' },
  { id: 'part', labelKey: 'paf.assets.filterPart', titleKey: 'paf.assets.filterPartTitle' },
];

const DEFAULT_EDIT_OPTS = {
  detail: 75,
  collinearDeg: 4,
  minSizeMm: 0,
  closeGapMm: 0.05,
};

type UnifiedAssetEntry =
  | {
      kindTag: 'local';
      id: string;
      kind: AssetKind;
      name: string;
      filename: string;
      ext: string;
      sizeBytes: number;
      modified: string;
      local: AssetSummary;
      cloud?: CloudAssetSummary;
      isSynced: boolean;
      isCloudOnly: false;
    }
  | {
      kindTag: 'cloudOnly';
      id: string;
      kind: AssetKind;
      name: string;
      filename: string;
      ext: string;
      sizeBytes: number;
      modified: string;
      local?: undefined;
      cloud: CloudAssetSummary;
      isSynced: true;
      isCloudOnly: true;
    };

interface PendingAssetDelete {
  id: string;
  name: string;
  cloudSynced: boolean;
  cloudOnly: boolean;
  x: number;
  y: number;
}

interface AssetContextMenu {
  entry: UnifiedAssetEntry;
  x: number;
  y: number;
}

interface LiveSvgPreview {
  targetId: string;
  paths: SvgPolyline[];
  widthMm: number;
  heightMm: number;
}

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface WindowRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function defaultWindowRect(): WindowRect {
  if (typeof window === 'undefined') return { x: 40, y: 24, w: 1200, h: 780 };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(640, Math.min(1680, Math.round(vw * 0.96)));
  const h = Math.max(440, Math.round(vh * 0.92));
  const x = Math.max(6, Math.round((vw - w) / 2));
  const y = Math.max(6, Math.round((vh - h) / 2));
  return { x, y, w, h };
}

export function AssetsPage() {
  const t = useT();
  const open = useAssetStore((s) => s.open);
  const index = useAssetStore((s) => s.index);
  const filter = useAssetStore((s) => s.filter);
  const view = useAssetStore((s) => s.view);
  const search = useAssetStore((s) => s.search);
  const selectedId = useAssetStore((s) => s.selectedId);
  const staged = useAssetStore((s) => s.staged);
  const thumbTick = useAssetStore((s) => s.thumbTick);
  const cloudAssets = useAssetStore((s) => s.cloudAssets);
  const cloudSyncingIds = useAssetStore((s) => s.cloudSyncingIds);
  const cloudDownloadingIds = useAssetStore((s) => s.cloudDownloadingIds);
  const cloudError = useAssetStore((s) => s.cloudError);
  const closePage = useAssetStore((s) => s.closePage);
  const setFilter = useAssetStore((s) => s.setFilter);
  const setView = useAssetStore((s) => s.setView);
  const setSearch = useAssetStore((s) => s.setSearch);
  const selectAsset = useAssetStore((s) => s.selectAsset);
  const stageImportedFile = useAssetStore((s) => s.stageImportedFile);
  const duplicateAsset = useAssetStore((s) => s.duplicateAsset);
  const deleteAsset = useAssetStore((s) => s.deleteAsset);
  const deleteCloudOnlyAsset = useAssetStore((s) => s.deleteCloudOnlyAsset);
  const toggleAssetCloudSync = useAssetStore((s) => s.toggleAssetCloudSync);
  const downloadCloudAsset = useAssetStore((s) => s.downloadCloudAsset);
  const getAssetDownloadFile = useAssetStore((s) => s.getAssetDownloadFile);

  const user = useCloudStore((s) => s.user);
  const allowance = useCloudStore((s) => s.allowance);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const assetMenuRef = useRef<HTMLDivElement>(null);
  const [draggingOver, setDraggingOver] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingAssetDelete | null>(null);
  const [alsoDeleteCloud, setAlsoDeleteCloud] = useState(false);
  const [assetMenu, setAssetMenu] = useState<AssetContextMenu | null>(null);
  const [maximized, setMaximized] = useState(false);
  const [winRect, setWinRect] = useState<WindowRect>(() => defaultWindowRect());
  const [liveSvgPreview, setLiveSvgPreview] = useState<LiveSvgPreview | null>(null);
  const [leftWidth, setLeftWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 270;
    const raw = Number(window.localStorage.getItem('gcad.assets.leftWidth'));
    return Number.isFinite(raw) ? Math.max(225, Math.min(480, raw)) : 270;
  });
  const [rightWidth, setRightWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 310;
    const raw = Number(window.localStorage.getItem('gcad.assets.rightWidth'));
    return Number.isFinite(raw) ? Math.max(250, Math.min(520, raw)) : 310;
  });
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 820px)').matches : false,
  );

  const handleLiveSvgChange = useCallback((next: LiveSvgPreview | null) => {
    setLiveSvgPreview(next);
  }, []);

  useEffect(() => {
    if (!open) return;
    void useAssetStore.getState().init();
    if (user) void useAssetStore.getState().refreshCloudAssets();
  }, [open, user]);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 820px)');
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const onWinResize = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setWinRect((prev) => {
        const w = Math.min(prev.w, Math.max(320, vw - 12));
        const h = Math.min(prev.h, Math.max(300, vh - 12));
        const x = Math.max(0, Math.min(prev.x, vw - Math.min(w, 180)));
        const y = Math.max(0, Math.min(prev.y, vh - 48));
        if (x === prev.x && y === prev.y && w === prev.w && h === prev.h) return prev;
        return { x, y, w, h };
      });
    };
    window.addEventListener('resize', onWinResize);
    return () => window.removeEventListener('resize', onWinResize);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingDelete) {
          e.preventDefault();
          e.stopPropagation();
          setPendingDelete(null);
          return;
        }
        if (assetMenu) {
          e.preventDefault();
          e.stopPropagation();
          setAssetMenu(null);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, pendingDelete, assetMenu]);

  useEffect(() => {
    if (!pendingDelete && !assetMenu) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (pendingDelete && confirmRef.current && target && !confirmRef.current.contains(target)) {
        setPendingDelete(null);
      }
      if (assetMenu && assetMenuRef.current && target && !assetMenuRef.current.contains(target)) {
        setAssetMenu(null);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [pendingDelete, assetMenu]);

  const unifiedAssets = useMemo<UnifiedAssetEntry[]>(() => {
    const q = search.trim().toLowerCase();
    const cloudById = new Map(cloudAssets.map((c) => [c.id, c]));
    const localIds = new Set(index.assets.map((a) => a.id));
    const entries: UnifiedAssetEntry[] = [];

    for (const a of index.assets) {
      if (filter !== 'all' && a.kind !== filter) continue;
      if (q && !a.name.toLowerCase().includes(q) && !a.filename.toLowerCase().includes(q)) continue;
      const cloud = cloudById.get(a.id);
      entries.push({
        kindTag: 'local',
        id: a.id,
        kind: a.kind,
        name: a.name,
        filename: a.filename,
        ext: a.ext,
        sizeBytes: a.sizeBytes,
        modified: a.modified,
        local: a,
        cloud,
        isSynced: Boolean(user && (a.cloudSynced || cloud)),
        isCloudOnly: false,
      });
    }

    for (const c of cloudAssets) {
      if (localIds.has(c.id)) continue;
      if (filter !== 'all' && c.kind !== filter) continue;
      if (q && !c.name.toLowerCase().includes(q) && !c.filename.toLowerCase().includes(q)) continue;
      entries.push({
        kindTag: 'cloudOnly',
        id: c.id,
        kind: c.kind,
        name: c.name,
        filename: c.filename,
        ext: c.ext,
        sizeBytes: c.sizeBytes,
        modified: c.modified || c.updatedAt,
        cloud: c,
        isSynced: true,
        isCloudOnly: true,
      });
    }

    entries.sort((a, b) => (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0));
    return entries;
  }, [index.assets, cloudAssets, filter, search, user]);

  const selectedAsset = useMemo(
    () => (selectedId ? index.assets.find((a) => a.id === selectedId) ?? null : null),
    [index.assets, selectedId],
  );

  const syncedAssetCount = useMemo(
    () => index.assets.filter((a) => a.cloudSynced).length,
    [index.assets],
  );

  if (!open) return null;

  const startResizeLeft = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftWidth;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(225, Math.min(480, Math.round(startW + (ev.clientX - startX))));
      setLeftWidth(next);
      try {
        window.localStorage.setItem('gcad.assets.leftWidth', String(next));
      } catch {
        // ignore storage restrictions
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startResizeRight = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = rightWidth;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(250, Math.min(520, Math.round(startW - (ev.clientX - startX))));
      setRightWidth(next);
      try {
        window.localStorage.setItem('gcad.assets.rightWidth', String(next));
      } catch {
        // ignore storage restrictions
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startWindowMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (maximized || narrow || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select, textarea, a, [role="button"]')) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = winRect;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const onMove = (ev: PointerEvent) => {
      const nextX = Math.max(160 - startRect.w, Math.min(vw - 160, Math.round(startRect.x + (ev.clientX - startX))));
      const nextY = Math.max(0, Math.min(vh - 48, Math.round(startRect.y + (ev.clientY - startY))));
      setWinRect({ ...startRect, x: nextX, y: nextY });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const startWindowResize = (dir: ResizeDir, e: React.PointerEvent<HTMLDivElement>) => {
    if (maximized || narrow || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const startRect = winRect;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minW = Math.min(640, vw);
    const minH = Math.min(440, vh);
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      let { x, y, w, h } = startRect;
      if (dir.includes('e')) {
        w = Math.max(minW, Math.min(vw - x, Math.round(startRect.w + dx)));
      }
      if (dir.includes('s')) {
        h = Math.max(minH, Math.min(vh - y, Math.round(startRect.h + dy)));
      }
      if (dir.includes('w')) {
        const right = startRect.x + startRect.w;
        const clampedX = Math.max(0, Math.min(right - minW, Math.round(startRect.x + dx)));
        x = clampedX;
        w = right - clampedX;
      }
      if (dir.includes('n')) {
        const bottom = startRect.y + startRect.h;
        const clampedY = Math.max(0, Math.min(bottom - minH, Math.round(startRect.y + dy)));
        y = clampedY;
        h = bottom - clampedY;
      }
      setWinRect({ x, y, w, h });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const askDeleteEntry = (entry: UnifiedAssetEntry, event: React.MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setAlsoDeleteCloud(false);
    setPendingDelete({
      id: entry.id,
      name: entry.name,
      cloudSynced: entry.isSynced,
      cloudOnly: entry.isCloudOnly,
      x: rect.left + rect.width / 2,
      y: rect.bottom + 6,
    });
  };

  const handleDownloadEntryFile = async (entry: UnifiedAssetEntry) => {
    try {
      if (entry.isCloudOnly) {
        await downloadCloudAsset(entry.cloud);
        return;
      }
      const file = await getAssetDownloadFile(entry.id);
      if (file) downloadBytes(file.bytes, file.filename, file.mime);
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : String(err));
    }
  };

  const confirmLayout = pendingDelete
    ? (() => {
        const left = Math.max(8, Math.min(pendingDelete.x - 110, window.innerWidth - 240));
        const top = Math.max(8, Math.min(pendingDelete.y, window.innerHeight - 150));
        return {
          left,
          top,
          caret: Math.min(Math.max(pendingDelete.x - left - 5, 12), 220 - 12),
        };
      })()
    : null;

  const handleFiles = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setUploadErr(null);
    try {
      await stageImportedFile(file);
    } catch (err) {
      setUploadErr(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingOver(false);
    void handleFiles(e.dataTransfer.files);
  };

  const dialogRectStyle: CSSProperties = narrow
    ? {
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        maxWidth: '100%',
        maxHeight: '100%',
        borderRadius: 0,
      }
    : maximized
      ? {
          position: 'fixed',
          left: 6,
          top: 6,
          width: 'calc(100vw - 12px)',
          height: 'calc(100vh - 12px)',
          maxWidth: 'calc(100vw - 12px)',
          maxHeight: 'calc(100vh - 12px)',
          borderRadius: 10,
        }
      : {
          position: 'fixed',
          left: winRect.x,
          top: winRect.y,
          width: winRect.w,
          height: winRect.h,
          maxWidth: '100vw',
          maxHeight: '100vh',
        };

  return (
    <div
      style={backdropStyle}
      onDragOver={(e) => {
        e.preventDefault();
        setDraggingOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDraggingOver(false);
      }}
      onDrop={handleDrop}
    >
      <style>{`
        .gcad-asset-card:hover .gcad-asset-act,
        .gcad-asset-card:focus-within .gcad-asset-act { opacity: 1 !important; }
        .gcad-asset-act:hover { background: var(--gcad-hover-fill) !important; color: var(--gcad-text) !important; }
        .gcad-assets-resizer:hover > div { background: var(--gcad-accent) !important; opacity: 0.75; }
        @media (hover: none) { .gcad-asset-act { opacity: 1 !important; } }
        @keyframes gcad-confirm-in {
          from { opacity: 0; transform: translateY(-3px); }
          to { opacity: 1; transform: none; }
        }
      `}</style>

      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('paf.assets.title')}
        style={{
          ...shellStyle,
          ...dialogRectStyle,
          ...(draggingOver ? { borderColor: cssVar('accent') } : null),
        }}
      >
        {!narrow && !maximized
          ? WIN_RESIZE_HANDLES.map((h) => (
              <div
                key={h.dir}
                aria-hidden
                onPointerDown={(e) => startWindowResize(h.dir, e)}
                style={{
                  position: 'absolute',
                  zIndex: 25,
                  ...h.style,
                }}
              />
            ))
          : null}

        <input
          ref={fileInputRef}
          type="file"
          accept={IMPORT_ACCEPT_ATTR}
          style={{ display: 'none' }}
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {/* Header */}
        <div
          onPointerDown={startWindowMove}
          onDoubleClick={(e) => {
            if (narrow) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest('button, input')) return;
            setMaximized((m) => !m);
          }}
          style={{
            ...headerStyle,
            cursor: narrow || maximized ? 'default' : 'move',
            userSelect: 'none',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <div style={headerIconWrap}>
              <Layers size={17} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15.5, fontWeight: 700, color: cssVar('text') }}>{t('paf.assets.title')}</div>
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 1 }}>
                {index.assets.length === 1
                  ? t('paf.assets.localCountOne')
                  : t('paf.assets.localCountMany', { count: index.assets.length })}
                {user
                  ? t('paf.assets.cloudSyncedCount', { count: syncedAssetCount, max: allowance.maxAssets })
                  : t('paf.assets.tagline')}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              style={primaryBtnStyle}
              title={t('paf.assets.addAssetTitle')}
            >
              <Plus size={14} />
              <span>{t('paf.assets.addAsset')}</span>
            </button>
            {!narrow ? (
              <button
                type="button"
                aria-label={maximized ? t('paf.assets.restoreWindow') : t('paf.assets.maximizeWindow')}
                title={maximized ? t('paf.pp.restoreSize') : t('paf.pp.maximize')}
                onClick={() => setMaximized((m) => !m)}
                style={closeBtnStyle}
              >
                {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            ) : null}
            <button type="button" aria-label={t('paf.assets.closeAssets')} onClick={closePage} style={closeBtnStyle}>
              <X size={16} />
            </button>
          </div>
        </div>

        {uploadErr || cloudError ? (
          <div role="alert" style={errorBannerStyle}>
            <span>{uploadErr || cloudError}</span>
            <button
              type="button"
              onClick={() => {
                setUploadErr(null);
                useAssetStore.setState({ cloudError: null });
              }}
              style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer' }}
            >
              <X size={13} />
            </button>
          </div>
        ) : null}

        {/* Multi-pane body */}
        <div
          style={{
            display: 'flex',
            flex: 1,
            minHeight: 0,
            flexDirection: narrow ? 'column' : 'row',
          }}
        >
          {/* Left browser column (DesignDrawer card & row format + unified cloud items) */}
          <div
            style={{
              ...(narrow
                ? { borderBottom: `1px solid ${cssVar('border-muted')}`, maxHeight: '40%' }
                : { width: leftWidth, flex: 'none' }),
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              minWidth: 0,
              background: cssVar('chrome-inset'),
            }}
          >
            <div style={{ padding: '10px 10px 8px', display: 'flex', flexDirection: 'column', gap: 7, flex: 'none' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div style={searchWrapStyle}>
                  <Search size={13} color={cssVar('text-muted')} />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t('paf.assets.searchPlaceholder')}
                    aria-label={t('paf.assets.searchAria')}
                    style={searchInputStyle}
                  />
                  {search ? (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      style={{ border: 'none', background: 'transparent', color: cssVar('text-muted'), cursor: 'pointer', padding: 0 }}
                    >
                      <X size={12} />
                    </button>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label={t('paf.assets.gridView')}
                  aria-pressed={view === 'grid'}
                  onClick={() => setView('grid')}
                  style={iconToggleStyle(view === 'grid')}
                >
                  <LayoutGrid size={13} />
                </button>
                <button
                  type="button"
                  aria-label={t('paf.assets.listView')}
                  aria-pressed={view === 'list'}
                  onClick={() => setView('list')}
                  style={iconToggleStyle(view === 'list')}
                >
                  <List size={13} />
                </button>
              </div>

              {/* Single-row filter tabs */}
              <div style={{ display: 'flex', gap: 4, flexWrap: 'nowrap' }}>
                {FILTER_TABS.map((tab) => {
                  const active = filter === tab.id;
                  const tabTitle = t(tab.titleKey);
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilter(tab.id)}
                      title={tabTitle}
                      aria-label={tabTitle}
                      style={{
                        flex: '1 1 0',
                        minWidth: 0,
                        height: 25,
                        padding: '0 6px',
                        borderRadius: 6,
                        border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
                        background: active ? cssVar('accent-soft') : cssVar('section-bg'),
                        color: active ? cssVar('accent') : cssVar('text-faint'),
                        fontSize: 11,
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                      }}
                    >
                      {tab.id === 'image' ? (
                        <ImageIcon size={14} />
                      ) : tab.id === 'part' ? (
                        <SolidCubeIcon size={14} />
                      ) : (
                        t(tab.labelKey)
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div
              className="gcad-scroll"
              style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '2px 8px 10px' }}
            >
              {unifiedAssets.length === 0 ? (
                <div
                  onClick={() => fileInputRef.current?.click()}
                  style={{
                    marginTop: 10,
                    padding: '24px 14px',
                    borderRadius: 10,
                    border: `1px dashed ${cssVar('border')}`,
                    background: cssVar('section-bg'),
                    textAlign: 'center',
                    cursor: 'pointer',
                    color: cssVar('text-muted'),
                    fontSize: 12,
                    lineHeight: 1.5,
                  }}
                >
                  <FolderUp size={22} style={{ marginBottom: 6, opacity: 0.7 }} />
                  <div style={{ fontWeight: 600, color: cssVar('text') }}>
                    {index.assets.length === 0 ? t('paf.assets.noneSaved') : t('paf.assets.noneMatching')}
                  </div>
                  <div style={{ marginTop: 3 }}>
                    {t('paf.assets.dropHint')}
                  </div>
                </div>
              ) : view === 'grid' ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))', gap: 8 }}>
                  {unifiedAssets.map((entry) => (
                    <AssetGridCard
                      key={entry.id}
                      entry={entry}
                      selected={!staged && !entry.isCloudOnly && selectedId === entry.id}
                      thumbTick={thumbTick}
                      liveSvg={liveSvgPreview && liveSvgPreview.targetId === entry.id ? liveSvgPreview : undefined}
                      syncing={Boolean(cloudSyncingIds[entry.id])}
                      downloading={Boolean(cloudDownloadingIds[entry.id])}
                      onSelect={() => {
                        if (entry.isCloudOnly) void downloadCloudAsset(entry.cloud);
                        else selectAsset(entry.id);
                      }}
                      onToggleCloud={() => void toggleAssetCloudSync(entry.id)}
                      onCopy={() => void duplicateAsset(entry.id)}
                      onDownload={() => void downloadCloudAsset(entry.cloud!)}
                      onAskDelete={(ev) => askDeleteEntry(entry, ev)}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        setAssetMenu({ entry, x: ev.clientX, y: ev.clientY });
                      }}
                    />
                  ))}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  {unifiedAssets.map((entry) => (
                    <AssetListRow
                      key={entry.id}
                      entry={entry}
                      selected={!staged && !entry.isCloudOnly && selectedId === entry.id}
                      thumbTick={thumbTick}
                      liveSvg={liveSvgPreview && liveSvgPreview.targetId === entry.id ? liveSvgPreview : undefined}
                      syncing={Boolean(cloudSyncingIds[entry.id])}
                      downloading={Boolean(cloudDownloadingIds[entry.id])}
                      onSelect={() => {
                        if (entry.isCloudOnly) void downloadCloudAsset(entry.cloud);
                        else selectAsset(entry.id);
                      }}
                      onToggleCloud={() => void toggleAssetCloudSync(entry.id)}
                      onCopy={() => void duplicateAsset(entry.id)}
                      onDownload={() => void downloadCloudAsset(entry.cloud!)}
                      onAskDelete={(ev) => askDeleteEntry(entry, ev)}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        setAssetMenu({ entry, x: ev.clientX, y: ev.clientY });
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>

          {!narrow ? (
            <div
              role="separator"
              aria-label={t('paf.assets.resizeListAria')}
              aria-orientation="vertical"
              className="gcad-assets-resizer"
              onPointerDown={startResizeLeft}
              style={paneDividerStyle}
            >
              <div style={paneDividerLineStyle} />
            </div>
          ) : null}

          {/* Right detail / staging / editor workspace */}
          <div
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              padding: narrow ? 8 : 10,
            }}
          >
            {staged ? (
              <StagedImportInspector
                staged={staged}
                wide={!narrow}
                rightWidth={rightWidth}
                onStartResizeRight={startResizeRight}
                onLiveSvgChange={handleLiveSvgChange}
              />
            ) : selectedAsset ? (
              <SavedAssetInspector
                asset={selectedAsset}
                wide={!narrow}
                rightWidth={rightWidth}
                onStartResizeRight={startResizeRight}
                onLiveSvgChange={handleLiveSvgChange}
              />
            ) : (
              <EmptyInspector onUpload={() => fileInputRef.current?.click()} />
            )}
          </div>
        </div>
      </div>

      {pendingDelete && confirmLayout ? (
        <div
          ref={confirmRef}
          role="alertdialog"
          aria-label={t('paf.assets.deleteDialogAria', { name: pendingDelete.name })}
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            zIndex: 230,
            left: confirmLayout.left,
            top: confirmLayout.top,
            width: 232,
            padding: '10px 12px 11px',
            borderRadius: 8,
            border: `1px solid ${cssVar('border-strong')}`,
            background: cssVar('surface-solid'),
            color: cssVar('text'),
            boxShadow: cssVar('shadow'),
            animation: 'gcad-confirm-in 120ms ease-out',
          }}
        >
          <span
            aria-hidden
            style={{
              position: 'absolute',
              top: -5,
              left: confirmLayout.caret,
              width: 9,
              height: 9,
              background: cssVar('surface-solid'),
              borderLeft: `1px solid ${cssVar('border-strong')}`,
              borderTop: `1px solid ${cssVar('border-strong')}`,
              transform: 'rotate(45deg)',
            }}
          />
          <p style={{ margin: '0 0 2px', fontSize: 12, lineHeight: 1.35 }}>
            {pendingDelete.cloudOnly ? t('paf.assets.deleteFromCloudPrefix') : t('paf.assets.deletePrefix')}
            <strong>{pendingDelete.name}</strong>?
          </p>
          <p style={{ margin: '0 0 9px', fontSize: 10.5, color: cssVar('text-muted') }}>
            {pendingDelete.cloudOnly
              ? t('paf.assets.deleteCloudOnlySub')
              : pendingDelete.cloudSynced
                ? t('paf.assets.deleteLocalSyncedSub')
                : t('paf.assets.cannotBeUndone')}
          </p>
          {!pendingDelete.cloudOnly && pendingDelete.cloudSynced ? (
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                margin: '0 0 10px',
                fontSize: 11,
                color: cssVar('text-faint'),
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                checked={alsoDeleteCloud}
                onChange={(e) => setAlsoDeleteCloud(e.target.checked)}
                style={{ accentColor: cssVar('accent') }}
              />
              <span>{t('paf.assets.alsoRemoveCloud')}</span>
            </label>
          ) : null}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button
              type="button"
              onClick={() => setPendingDelete(null)}
              style={{ ...secondaryBtnStyle, height: 24, padding: '0 10px', fontSize: 11 }}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              autoFocus
              onClick={() => {
                const { id, cloudOnly, cloudSynced } = pendingDelete;
                const deleteCloud = cloudSynced && alsoDeleteCloud;
                setPendingDelete(null);
                if (cloudOnly) {
                  void deleteCloudOnlyAsset(id);
                } else {
                  void deleteAsset(id, { alsoCloud: deleteCloud });
                }
              }}
              style={{
                height: 24,
                padding: '0 10px',
                borderRadius: 5,
                border: `1px solid ${cssVar('danger-border')}`,
                background: cssVar('danger-soft'),
                color: cssVar('danger'),
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('common.delete')}
            </button>
          </div>
        </div>
      ) : null}

      {assetMenu ? (
        <div
          ref={assetMenuRef}
          role="menu"
          aria-label={assetMenu.entry.name}
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            ...menuPanelStyle,
            position: 'fixed',
            zIndex: 235,
            left: Math.max(8, Math.min(assetMenu.x, window.innerWidth - 196)),
            top: Math.max(8, Math.min(assetMenu.y, window.innerHeight - 180)),
          }}
        >
          {assetMenu.entry.isCloudOnly ? (
            <>
              <MenuItem
                onClick={() => {
                  const target = assetMenu.entry;
                  setAssetMenu(null);
                  if (target.cloud) void downloadCloudAsset(target.cloud);
                }}
              >
                {t('paf.assets.downloadToLibrary')}
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem
                danger
                onClick={() => {
                  const target = assetMenu.entry;
                  setAssetMenu(null);
                  void deleteCloudOnlyAsset(target.id);
                }}
              >
                {t('paf.assets.deleteFromCloud')}
              </MenuItem>
            </>
          ) : (
            <>
              <MenuItem
                onClick={() => {
                  const target = assetMenu.entry;
                  setAssetMenu(null);
                  void handleDownloadEntryFile(target);
                }}
              >
                {t('paf.assets.downloadFile')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  const target = assetMenu.entry;
                  setAssetMenu(null);
                  void toggleAssetCloudSync(target.id);
                }}
              >
                {assetMenu.entry.isSynced ? t('paf.assets.removeFromCloud') : t('paf.assets.uploadToCloud')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  const target = assetMenu.entry;
                  setAssetMenu(null);
                  void duplicateAsset(target.id);
                }}
              >
                {t('common.duplicate')}
              </MenuItem>
              <div style={menuDividerStyle} />
              <MenuItem
                danger
                onClick={() => {
                  const target = assetMenu.entry;
                  const mx = assetMenu.x;
                  const my = assetMenu.y;
                  setAssetMenu(null);
                  setAlsoDeleteCloud(false);
                  setPendingDelete({
                    id: target.id,
                    name: target.name,
                    cloudSynced: target.isSynced,
                    cloudOnly: false,
                    x: mx,
                    y: my,
                  });
                }}
              >
                {t('common.delete')}
              </MenuItem>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function kindBadgeLabel(asset: { kind: AssetKind; ext: string }): string {
  if (asset.kind === 'svg') return 'SVG';
  if (asset.kind === 'image') return (asset.ext || 'IMG').toUpperCase();
  return (asset.ext || 'PART').toUpperCase();
}

function KindIcon({ kind, size = 16 }: { kind: AssetKind; size?: number }) {
  if (kind === 'svg') return <FileCode2 size={size} />;
  if (kind === 'image') return <ImageIcon size={size} />;
  return <Box size={size} />;
}

function useAssetThumbnailUrl(assetId: string, hasThumb: boolean, thumbTick: number): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!hasThumb) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    void useAssetStore
      .getState()
      .readThumbnail(assetId)
      .then((blob) => {
        if (cancelled || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [assetId, hasThumb, thumbTick]);
  return url;
}

function InlineSvgThumb({
  paths,
  widthMm,
  heightMm,
}: {
  paths: readonly SvgPolyline[];
  widthMm: number;
  heightMm: number;
}) {
  const w = Math.max(widthMm, 1e-4);
  const h = Math.max(heightMm, 1e-4);
  const padX = w * 0.12;
  const padY = h * 0.12;
  return (
    <svg
      viewBox={`${-padX} ${-padY} ${w + padX * 2} ${h + padY * 2}`}
      preserveAspectRatio="xMidYMid meet"
      style={{ width: '100%', height: '100%', display: 'block', background: '#14161b' }}
    >
      {paths.map((poly, idx) => {
        if (poly.points.length < 2) return null;
        const d = poly.points
          .map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${px.toFixed(3)} ${(h - py).toFixed(3)}`)
          .join(' ') + (poly.closed ? ' Z' : '');
        return (
          <path
            key={idx}
            d={d}
            fill="none"
            stroke="#7dd3fc"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
    </svg>
  );
}

function AssetGridCard({
  entry,
  selected,
  thumbTick,
  liveSvg,
  syncing,
  downloading,
  onSelect,
  onToggleCloud,
  onCopy,
  onDownload,
  onAskDelete,
  onContextMenu,
}: {
  entry: UnifiedAssetEntry;
  selected: boolean;
  thumbTick: number;
  liveSvg?: LiveSvgPreview;
  syncing: boolean;
  downloading: boolean;
  onSelect: () => void;
  onToggleCloud: () => void;
  onCopy: () => void;
  onDownload: () => void;
  onAskDelete: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const t = useT();
  const localThumbUrl = useAssetThumbnailUrl(
    entry.id,
    Boolean(entry.local?.thumbnail),
    thumbTick,
  );
  const [cloudImgFailed, setCloudImgFailed] = useState(false);
  const thumbUrl =
    localThumbUrl ??
    (entry.isCloudOnly && entry.cloud.hasThumbnail && !cloudImgFailed
      ? `/api/sync/assets/${encodeURIComponent(entry.id)}/thumbnail`
      : null);

  const subText = entry.isCloudOnly
    ? downloading
      ? t('paf.assets.downloading')
      : t('paf.assets.inCloudBytes', { size: formatBytes(entry.sizeBytes) })
    : entry.local?.kind === 'svg' && entry.local.variants && entry.local.variants.length > 0
      ? entry.local.variants.length === 1
        ? t('paf.assets.editsOneBytes', { size: formatBytes(entry.sizeBytes) })
        : t('paf.assets.editsManyBytes', { count: entry.local.variants.length, size: formatBytes(entry.sizeBytes) })
      : formatBytes(entry.sizeBytes);

  return (
    <div
      className="gcad-asset-card"
      onContextMenu={onContextMenu}
      style={{ position: 'relative', minWidth: 0 }}
    >
      <button
        type="button"
        onClick={onSelect}
        title={entry.isCloudOnly ? t('paf.assets.inCloudClickTitle', { name: entry.name }) : entry.name}
        style={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
          padding: 4,
          borderRadius: 7,
          border: `1px solid ${selected ? cssVar('accent-border-strong') : cssVar('border')}`,
          background: selected ? cssVar('accent-soft') : cssVar('section-bg'),
          color: cssVar('text'),
          cursor: 'pointer',
          textAlign: 'left',
          opacity: entry.isCloudOnly ? 0.88 : 1,
        }}
      >
        <div
          style={{
            width: '100%',
            aspectRatio: '16 / 10',
            borderRadius: 5,
            background: '#14161b',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          {liveSvg ? (
            <InlineSvgThumb
              paths={liveSvg.paths}
              widthMm={liveSvg.widthMm}
              heightMm={liveSvg.heightMm}
            />
          ) : thumbUrl ? (
            <img
              src={thumbUrl}
              alt=""
              onError={() => {
                if (entry.isCloudOnly) setCloudImgFailed(true);
              }}
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
          ) : (
            <span style={{ color: cssVar('text-muted') }}>
              <KindIcon kind={entry.kind} size={22} />
            </span>
          )}
          <span style={cornerBadgeStyle}>{kindBadgeLabel(entry)}</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 4, paddingRight: 44, minWidth: 0 }}>
          {entry.isSynced ? (
            <Cloud
              size={11}
              style={{ flex: 'none', color: cssVar('accent') }}
            />
          ) : null}
          <span
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {entry.name}
          </span>
        </div>
        <div
          style={{
            fontSize: 10,
            color: cssVar('text-muted'),
            paddingRight: 44,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {subText}
        </div>
      </button>

      {/* Top-right hover Delete button */}
      <div style={{ position: 'absolute', top: 6, right: 6, display: 'flex', gap: 3 }}>
        <button
          type="button"
          className="gcad-asset-act"
          aria-label={t('paf.pp.deleteItem', { name: entry.name })}
          title={t('common.delete')}
          onClick={(e) => {
            e.stopPropagation();
            onAskDelete(e);
          }}
          style={cardActionBtnStyle}
        >
          <X size={12} />
        </button>
      </div>

      {/* Bottom-right Cloud Upload/Sync + Duplicate (or Download for cloud-only) */}
      <div style={{ position: 'absolute', right: 6, bottom: 6, display: 'flex', gap: 3 }}>
        {entry.isCloudOnly ? (
          <button
            type="button"
            className="gcad-asset-act"
            disabled={downloading}
            aria-label={t('paf.assets.downloadItemAria', { name: entry.name })}
            title={t('paf.assets.downloadFromCloudTitle')}
            onClick={(e) => {
              e.stopPropagation();
              onDownload();
            }}
            style={{
              ...cardActionBtnStyle,
              opacity: 1,
              color: cssVar('accent'),
              borderColor: cssVar('accent-border'),
            }}
          >
            {downloading ? <RefreshCw size={12} /> : <Download size={12} />}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="gcad-asset-act"
              disabled={syncing}
              aria-label={
                entry.isSynced
                  ? t('paf.assets.removeFromCloudAria', { name: entry.name })
                  : t('paf.assets.uploadToCloudAria', { name: entry.name })
              }
              title={
                syncing
                  ? t('paf.pp.syncing')
                  : entry.isSynced
                    ? t('paf.assets.syncedClickRemove')
                    : t('paf.assets.uploadToCloud')
              }
              onClick={(e) => {
                e.stopPropagation();
                onToggleCloud();
              }}
              style={{
                ...cardActionBtnStyle,
                ...(entry.isSynced
                  ? { opacity: 1, color: cssVar('accent'), borderColor: cssVar('accent-border') }
                  : null),
              }}
            >
              {syncing ? <RefreshCw size={12} /> : entry.isSynced ? <Cloud size={12} /> : <CloudUpload size={12} />}
            </button>
            <button
              type="button"
              className="gcad-asset-act"
              aria-label={t('paf.assets.copyItemAria', { name: entry.name })}
              title={t('paf.assets.makeCopyTitle')}
              onClick={(e) => {
                e.stopPropagation();
                onCopy();
              }}
              style={cardActionBtnStyle}
            >
              <Copy size={12} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function AssetListRow({
  entry,
  selected,
  thumbTick,
  liveSvg,
  syncing,
  downloading,
  onSelect,
  onToggleCloud,
  onCopy,
  onDownload,
  onAskDelete,
  onContextMenu,
}: {
  entry: UnifiedAssetEntry;
  selected: boolean;
  thumbTick: number;
  liveSvg?: LiveSvgPreview;
  syncing: boolean;
  downloading: boolean;
  onSelect: () => void;
  onToggleCloud: () => void;
  onCopy: () => void;
  onDownload: () => void;
  onAskDelete: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const t = useT();
  const localThumbUrl = useAssetThumbnailUrl(
    entry.id,
    Boolean(entry.local?.thumbnail),
    thumbTick,
  );
  const [cloudImgFailed, setCloudImgFailed] = useState(false);
  const thumbUrl =
    localThumbUrl ??
    (entry.isCloudOnly && entry.cloud.hasThumbnail && !cloudImgFailed
      ? `/api/sync/assets/${encodeURIComponent(entry.id)}/thumbnail`
      : null);

  return (
    <div
      className="gcad-asset-card"
      onContextMenu={onContextMenu}
      style={{ position: 'relative', minWidth: 0 }}
    >
      <button
        type="button"
        onClick={onSelect}
        title={entry.isCloudOnly ? t('paf.assets.inCloudClickTitle', { name: entry.name }) : entry.name}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          height: 38,
          padding: '0 68px 0 6px',
          borderRadius: 6,
          border: `1px solid ${selected ? cssVar('accent-border') : 'transparent'}`,
          background: selected ? cssVar('accent-soft') : 'transparent',
          color: cssVar('text'),
          cursor: 'pointer',
          textAlign: 'left',
          opacity: entry.isCloudOnly ? 0.85 : 1,
        }}
      >
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 42,
            height: 26,
            flex: 'none',
            borderRadius: 4,
            overflow: 'hidden',
            background: '#14161b',
            color: cssVar('text-muted'),
          }}
        >
          {liveSvg ? (
            <InlineSvgThumb
              paths={liveSvg.paths}
              widthMm={liveSvg.widthMm}
              heightMm={liveSvg.heightMm}
            />
          ) : thumbUrl ? (
            <img
              src={thumbUrl}
              alt=""
              onError={() => {
                if (entry.isCloudOnly) setCloudImgFailed(true);
              }}
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
          ) : (
            <KindIcon kind={entry.kind} size={13} />
          )}
        </span>
        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {entry.name}
            </span>
            {entry.isSynced ? (
              <Cloud size={11} style={{ flex: 'none', color: cssVar('accent') }} />
            ) : null}
          </span>
          <span style={{ fontSize: 10, color: cssVar('text-muted') }}>
            {kindBadgeLabel(entry)} · {entry.isCloudOnly ? (downloading ? t('paf.assets.downloading') : t('paf.assets.inCloud')) : formatBytes(entry.sizeBytes)}
          </span>
        </span>
      </button>

      <div style={{ position: 'absolute', top: 9, right: 6, display: 'flex', gap: 3 }}>
        {entry.isCloudOnly ? (
          <button
            type="button"
            className="gcad-asset-act"
            disabled={downloading}
            aria-label={t('paf.assets.downloadItemAria', { name: entry.name })}
            title={t('paf.assets.downloadFromCloudTitle')}
            onClick={(e) => {
              e.stopPropagation();
              onDownload();
            }}
            style={{ ...cardActionBtnStyle, opacity: 1, color: cssVar('accent'), borderColor: cssVar('accent-border') }}
          >
            {downloading ? <RefreshCw size={12} /> : <Download size={12} />}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="gcad-asset-act"
              disabled={syncing}
              aria-label={
                entry.isSynced
                  ? t('paf.assets.removeFromCloudAria', { name: entry.name })
                  : t('paf.assets.uploadToCloudAria', { name: entry.name })
              }
              title={entry.isSynced ? t('paf.assets.syncedShortClickRemove') : t('paf.assets.uploadToCloud')}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCloud();
              }}
              style={{
                ...cardActionBtnStyle,
                ...(entry.isSynced ? { opacity: 1, color: cssVar('accent'), borderColor: cssVar('accent-border') } : null),
              }}
            >
              {syncing ? <RefreshCw size={12} /> : entry.isSynced ? <Cloud size={12} /> : <CloudUpload size={12} />}
            </button>
            <button
              type="button"
              className="gcad-asset-act"
              aria-label={t('paf.assets.copyItemAria', { name: entry.name })}
              title={t('paf.assets.makeCopyTitle')}
              onClick={(e) => {
                e.stopPropagation();
                onCopy();
              }}
              style={cardActionBtnStyle}
            >
              <Copy size={12} />
            </button>
          </>
        )}
        <button
          type="button"
          className="gcad-asset-act"
          aria-label={t('paf.pp.deleteItem', { name: entry.name })}
          title={t('common.delete')}
          onClick={(e) => {
            e.stopPropagation();
            onAskDelete(e);
          }}
          style={cardActionBtnStyle}
        >
          <X size={12} />
        </button>
      </div>
    </div>
  );
}

function EmptyInspector({ onUpload }: { onUpload: () => void }) {
  const t = useT();
  return (
    <div
      style={{
        height: '100%',
        minHeight: 280,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        gap: 10,
        color: cssVar('text-muted'),
        padding: 24,
      }}
    >
      <Layers size={34} style={{ opacity: 0.45 }} />
      <div style={{ fontSize: 15, fontWeight: 600, color: cssVar('text') }}>
        {t('paf.assets.emptyTitle')}
      </div>
      <div style={{ fontSize: 12.5, maxWidth: 420, lineHeight: 1.5 }}>
        {t('paf.assets.emptyDesc')}
      </div>
      <button type="button" onClick={onUpload} style={primaryBtnStyle}>
        <Plus size={14} />
        <span>{t('paf.assets.addBtnLong')}</span>
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Staged Import Preview                                                      */
/* -------------------------------------------------------------------------- */

function StagedImportInspector({
  staged,
  wide,
  rightWidth,
  onStartResizeRight,
  onLiveSvgChange,
}: {
  staged: StagedImport;
  wide: boolean;
  rightWidth: number;
  onStartResizeRight: (e: React.PointerEvent<HTMLDivElement>) => void;
  onLiveSvgChange?: (next: LiveSvgPreview | null) => void;
}) {
  const t = useT();
  const updateStagedSvgOptions = useAssetStore((s) => s.updateStagedSvgOptions);
  const updateStagedSvgPaths = useAssetStore((s) => s.updateStagedSvgPaths);
  const setStagedName = useAssetStore((s) => s.setStagedName);
  const saveStagedToAssets = useAssetStore((s) => s.saveStagedToAssets);
  const placeStagedInWorkspace = useAssetStore((s) => s.placeStagedInWorkspace);
  const openStagedAsNewDesign = useAssetStore((s) => s.openStagedAsNewDesign);
  const clearStaged = useAssetStore((s) => s.clearStaged);
  const savePartThumbnail = useAssetStore((s) => s.savePartThumbnail);

  const [showOriginalOverlay, setShowOriginalOverlay] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const partCanvasRef = useRef<HTMLCanvasElement | null>(null);

  type StagedSvgSnap = { paths: SvgPolyline[]; opts: typeof DEFAULT_EDIT_OPTS };
  const [undoStack, setUndoStack] = useState<StagedSvgSnap[]>([]);
  const [redoStack, setRedoStack] = useState<StagedSvgSnap[]>([]);

  useEffect(() => {
    setUndoStack([]);
    setRedoStack([]);
  }, [staged.id]);

  useEffect(() => {
    if (staged.kind === 'svg' && staged.savedAssetId && staged.svgResult) {
      onLiveSvgChange?.({
        targetId: staged.savedAssetId,
        paths: staged.svgResult.paths,
        widthMm: staged.svgResult.widthMm,
        heightMm: staged.svgResult.heightMm,
      });
    } else {
      onLiveSvgChange?.(null);
    }
  }, [staged.kind, staged.savedAssetId, staged.svgResult, onLiveSvgChange]);

  useEffect(() => () => onLiveSvgChange?.(null), [onLiveSvgChange]);

  const snapshotStagedSvg = (): StagedSvgSnap | null =>
    staged.kind === 'svg' && staged.svgResult && staged.svgOptions
      ? { paths: staged.svgResult.paths, opts: { ...staged.svgOptions } }
      : null;

  const handleStagedPathsCommit = (nextPaths: SvgPolyline[]) => {
    const prev = snapshotStagedSvg();
    if (prev) {
      setUndoStack((s) => [...s.slice(-99), prev]);
      setRedoStack([]);
    }
    updateStagedSvgPaths(nextPaths);
  };

  const handleStagedOptionsChange = (patch: Partial<StagedImport['svgOptions']>) => {
    const prev = snapshotStagedSvg();
    if (prev) {
      setUndoStack((s) => [...s.slice(-99), prev]);
      setRedoStack([]);
    }
    updateStagedSvgOptions(patch);
  };

  const handleStagedUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1]!;
    const cur = snapshotStagedSvg();
    setUndoStack((s) => s.slice(0, -1));
    if (cur) setRedoStack((s) => [...s, cur]);
    updateStagedSvgOptions(prev.opts);
    updateStagedSvgPaths(prev.paths);
  };

  const handleStagedRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1]!;
    const cur = snapshotStagedSvg();
    setRedoStack((s) => s.slice(0, -1));
    if (cur) setUndoStack((s) => [...s, cur]);
    updateStagedSvgOptions(next.opts);
    updateStagedSvgPaths(next.paths);
  };

  useEffect(() => {
    if (staged.kind !== 'svg') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleStagedUndo();
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        handleStagedRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  const handleSave = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = await saveStagedToAssets();
      if (staged.kind === 'part' && partCanvasRef.current) {
        const blob = await new Promise<Blob | null>((resolve) =>
          partCanvasRef.current?.toBlob((b) => resolve(b), 'image/png'),
        );
        if (blob) await savePartThumbnail(saved.id, blob);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePlace = async (saveFirst: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await placeStagedInWorkspace(saveFirst);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenInNewDesign = async (saveFirst: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await openStagedAsNewDesign(saveFirst);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: wide ? `minmax(0, 1fr) 7px ${rightWidth}px` : 'minmax(0, 1fr)',
        gridTemplateRows: wide ? 'minmax(0, 1fr)' : 'minmax(260px, 1fr) auto',
        gap: wide ? 4 : 10,
        overflow: 'hidden',
      }}
    >
      {/* Left: full top-to-bottom editor or preview */}
      <div style={{ minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {staged.kind === 'svg' && staged.svgResult && staged.svgOptions ? (
          <SvgVectorEditor
            fillHeight
            originalPaths={staged.svgResult.originalPaths}
            paths={staged.svgResult.paths}
            widthMm={staged.svgResult.widthMm}
            heightMm={staged.svgResult.heightMm}
            showOriginalOverlay={showOriginalOverlay}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            onUndo={handleStagedUndo}
            onRedo={handleStagedRedo}
            onCommitPaths={handleStagedPathsCommit}
          />
        ) : null}

        {staged.kind === 'image' && staged.imageDataUrl ? (
          <div style={{ ...previewBoxStyle, flex: 1, minHeight: 0, overflow: 'hidden', gap: 8 }}>
            <div style={{ flex: 1, minHeight: 0, width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
              <img
                src={staged.imageDataUrl}
                alt={staged.name}
                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 6 }}
              />
            </div>
            {staged.pixelWidth && staged.pixelHeight ? (
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), flex: 'none' }}>
                {t('paf.assets.imageDimsHint', { w: staged.pixelWidth, h: staged.pixelHeight })}
              </div>
            ) : null}
          </div>
        ) : null}

        {staged.kind === 'part' ? (
          <div style={{ ...previewBoxStyle, flex: 1, minHeight: 0, overflow: 'hidden', alignItems: 'stretch' }}>
            {staged.loadingPreview ? (
              <StagedPartLoadingPanel
                filename={staged.filename}
                byteLength={staged.bytes.length}
                startedAt={staged.previewStartedAt}
                progress={staged.previewProgress}
                canInsertNow={Boolean(staged.dataBase64)}
                onInsertNow={() => void handlePlace(false)}
                onOpenInNewDesign={() => void handleOpenInNewDesign(false)}
                onCancel={() => useAssetStore.getState().cancelStagedPreview()}
              />
            ) : staged.previewSkippedLarge ? (
              <div
                style={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  padding: '24px 20px',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: 13.5, fontWeight: 600, color: cssVar('text') }}>
                  {staged.filename}{' '}
                  <span style={{ fontWeight: 400, color: cssVar('text-muted') }}>
                    · {(staged.bytes.length / (1024 * 1024)).toFixed(1)} MB
                  </span>
                </div>
                <div style={{ fontSize: 12, color: cssVar('text-muted'), maxWidth: 360, lineHeight: 1.5 }}>
                  {t('paf.assets.largePreviewSkipped')}
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap', justifyContent: 'center' }}>
                  <button
                    type="button"
                    onClick={() => void handlePlace(false)}
                    disabled={busy}
                    style={{
                      padding: '6px 14px',
                      borderRadius: 6,
                      border: `1px solid ${cssVar('accent')}`,
                      background: cssVar('accent'),
                      color: '#fff',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: busy ? 'wait' : 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {t('paf.assets.insertIntoWorkspace')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOpenInNewDesign(false)}
                    disabled={busy}
                    style={{
                      padding: '6px 14px',
                      borderRadius: 6,
                      border: `1px solid ${cssVar('border-strong')}`,
                      background: cssVar('section-bg'),
                      color: cssVar('text'),
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: busy ? 'wait' : 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {t('paf.assets.openInNewDesign')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void useAssetStore.getState().startStagedPartPreview()}
                    disabled={busy}
                    style={{
                      padding: '6px 14px',
                      borderRadius: 6,
                      border: `1px solid ${cssVar('border-strong')}`,
                      background: cssVar('section-bg'),
                      color: cssVar('text'),
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: busy ? 'wait' : 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {t('paf.assets.generatePreviewAnyway')}
                  </button>
                </div>
              </div>
            ) : staged.previewError ? (
              <div style={errorBannerStyle}>{staged.previewError}</div>
            ) : staged.previewSolids && staged.previewSolids.length > 0 ? (
              <Part3dPreview solids={staged.previewSolids} canvasRef={partCanvasRef} fillHeight />
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', color: cssVar('text-muted'), fontSize: 12.5 }}>
                {t('paf.assets.nativeGcadReadyBefore')}
                <code style={{ margin: '0 4px' }}>.gcad</code>
                {t('paf.assets.nativeGcadReadyAfter')}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {wide ? (
        <div
          role="separator"
          aria-label={t('paf.assets.resizeToolPaneAria')}
          aria-orientation="vertical"
          className="gcad-assets-resizer"
          onPointerDown={onStartResizeRight}
          style={paneDividerStyle}
        >
          <div style={paneDividerLineStyle} />
        </div>
      ) : null}

      {/* Right inspector column: name, metadata, controls, export & actions */}
      <div
        style={{
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          overflow: 'hidden',
        }}
      >
        <div
          className="gcad-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            paddingRight: 2,
          }}
        >
          <div style={{ ...controlsCardStyle, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={stagedBadgeStyle}>{t('paf.assets.importPreviewBadge')}</span>
              <button type="button" onClick={clearStaged} style={{ ...miniBtnStyle, height: 24 }}>
                <X size={12} />
                <span>{t('paf.pp.discard')}</span>
              </button>
            </div>
            <input
              type="text"
              value={staged.name}
              aria-label={t('paf.assets.assetNameAria')}
              placeholder={t('paf.assets.assetNamePlaceholder')}
              onChange={(e) => setStagedName(e.target.value)}
              style={{ ...textInputStyle, width: '100%', fontWeight: 600 }}
            />
            <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
              {staged.filename} · {formatBytes(staged.bytes.byteLength)}
            </div>
          </div>

          {staged.kind === 'svg' && staged.svgResult && staged.svgOptions ? (
            <SvgSimplifyControls
              opts={staged.svgOptions}
              originalSegments={staged.svgResult.originalSegmentCount}
              simplifiedSegments={staged.svgResult.simplifiedSegmentCount}
              closedLoops={staged.svgResult.closedLoopCount}
              openPaths={staged.svgResult.openPathCount}
              widthMm={staged.svgResult.widthMm}
              heightMm={staged.svgResult.heightMm}
              showOriginalOverlay={showOriginalOverlay}
              onToggleOriginalOverlay={setShowOriginalOverlay}
              onChange={handleStagedOptionsChange}
              onResetOriginal={() =>
                handleStagedOptionsChange({ detail: 100, collinearDeg: 0, minSizeMm: 0, closeGapMm: 0.05 })
              }
            />
          ) : null}

          {error ? <div style={errorBannerStyle}>{error}</div> : null}
        </div>

        <div
          style={{
            flex: 'none',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            paddingTop: 8,
            borderTop: `1px solid ${cssVar('border-muted')}`,
          }}
        >
          {staged.kind === 'svg' && staged.svgResult ? (
            <button
              type="button"
              onClick={() => exportSvgTextToFile(staged.name || staged.filename, staged.svgResult!.simplifiedSvg)}
              style={{ ...secondaryBtnStyle, width: '100%', justifyContent: 'center' }}
              title={t('paf.assets.exportSvgTitle')}
            >
              <Download size={14} />
              <span>{t('paf.assets.exportEditedSvg')}</span>
            </button>
          ) : null}
          {!staged.savedAssetId ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSave()}
              style={{ ...secondaryBtnStyle, width: '100%', justifyContent: 'center' }}
            >
              <Save size={14} />
              <span>{t('paf.assets.addToLibrary')}</span>
            </button>
          ) : (
            <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, fontSize: 12, color: cssVar('accent'), padding: '4px 0' }}>
              <Check size={14} /> {t('paf.assets.savedInAssets')}
            </span>
          )}
          {staged.kind === 'part' ? (
            <button
              type="button"
              disabled={busy || (Boolean(staged.loadingPreview) && !staged.dataBase64)}
              onClick={() => void handleOpenInNewDesign(false)}
              style={{ ...secondaryBtnStyle, width: '100%', justifyContent: 'center' }}
            >
              <span>{t('paf.assets.openInNewDesign')}</span>
            </button>
          ) : null}
          {!staged.savedAssetId ? (
            <button
              type="button"
              disabled={busy || (Boolean(staged.loadingPreview) && !staged.dataBase64)}
              onClick={() => void handlePlace(false)}
              style={{ ...secondaryBtnStyle, width: '100%', justifyContent: 'center' }}
            >
              <span>{staged.kind === 'part' ? t('paf.assets.insertWithoutSaving') : t('paf.assets.placeWithoutSaving')}</span>
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy || Boolean(staged.loadingPreview)}
            onClick={() => void handlePlace(true)}
            style={{ ...primaryBtnStyle, width: '100%', justifyContent: 'center' }}
          >
            <span>{staged.kind === 'part' ? t('paf.assets.saveAndAddWorkspace') : t('paf.assets.saveAndPlaceFace')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Saved Asset Inspector & Non-Destructive SVG Editor                         */
/* -------------------------------------------------------------------------- */

function SavedAssetInspector({
  asset,
  wide,
  rightWidth,
  onStartResizeRight,
  onLiveSvgChange,
}: {
  asset: AssetSummary;
  wide: boolean;
  rightWidth: number;
  onStartResizeRight: (e: React.PointerEvent<HTMLDivElement>) => void;
  onLiveSvgChange?: (next: LiveSvgPreview | null) => void;
}) {
  const t = useT();
  const renameAsset = useAssetStore((s) => s.renameAsset);
  const deleteAsset = useAssetStore((s) => s.deleteAsset);
  const saveSvgVariant = useAssetStore((s) => s.saveSvgVariant);
  const saveSvgAsNewAsset = useAssetStore((s) => s.saveSvgAsNewAsset);
  const setActiveSvgVariant = useAssetStore((s) => s.setActiveSvgVariant);
  const deleteSvgVariant = useAssetStore((s) => s.deleteSvgVariant);
  const placeSavedAssetInWorkspace = useAssetStore((s) => s.placeSavedAssetInWorkspace);
  const openPartAssetAsDesign = useAssetStore((s) => s.openPartAssetAsDesign);
  const toggleAssetCloudSync = useAssetStore((s) => s.toggleAssetCloudSync);
  const cloudSyncingIds = useAssetStore((s) => s.cloudSyncingIds);
  const loadAssetSvgText = useAssetStore((s) => s.loadAssetSvgText);
  const loadAssetImageUrl = useAssetStore((s) => s.loadAssetImageUrl);
  const loadPartPreviewSolids = useAssetStore((s) => s.loadPartPreviewSolids);
  const savePartThumbnail = useAssetStore((s) => s.savePartThumbnail);
  const user = useCloudStore((s) => s.user);
  const syncing = Boolean(cloudSyncingIds[asset.id]);

  const [nameDraft, setNameDraft] = useState(asset.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // SVG state
  const [rawOriginalSvg, setRawOriginalSvg] = useState<string | null>(null);
  const [svgEditOpts, setSvgEditOpts] = useState(DEFAULT_EDIT_OPTS);
  const [manualPaths, setManualPaths] = useState<SvgPolyline[] | null>(null);
  const [editingFromOriginal, setEditingFromOriginal] = useState(false);
  const [variantName, setVariantName] = useState('');
  const [showOriginalOverlay, setShowOriginalOverlay] = useState(false);

  type SavedSvgSnap = { opts: typeof DEFAULT_EDIT_OPTS; manualPaths: SvgPolyline[] | null };
  const [undoStack, setUndoStack] = useState<SavedSvgSnap[]>([]);
  const [redoStack, setRedoStack] = useState<SavedSvgSnap[]>([]);

  // Image state
  const [imageUrl, setImageUrl] = useState<string | null>(null);

  // Part state
  const [partSolids, setPartSolids] = useState<TessellatedSolid[] | null>(null);
  const [partLoading, setPartLoading] = useState(false);
  const partCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setNameDraft(asset.name);
    setConfirmDelete(false);
    setError(null);
    setRawOriginalSvg(null);
    setManualPaths(null);
    setUndoStack([]);
    setRedoStack([]);
    setImageUrl(null);
    setPartSolids(null);
    setEditingFromOriginal(false);
    setVariantName('');

    if (asset.kind === 'svg') {
      const activeVar = asset.variants?.find((v) => v.id === asset.activeVariantId);
      if (activeVar) {
        setSvgEditOpts({
          detail: activeVar.detail,
          collinearDeg: activeVar.collinearDeg,
          minSizeMm: activeVar.minSizeMm,
          closeGapMm: activeVar.closeGapMm,
        });
      } else {
        setSvgEditOpts({ detail: 100, collinearDeg: 0, minSizeMm: 0, closeGapMm: 0.05 });
      }
      void loadAssetSvgText(asset)
        .then((res) => {
          setRawOriginalSvg(res.rawOriginal);
          if (asset.activeVariantId && res.activeText && res.activeText !== res.rawOriginal) {
            try {
              const parsedVar = simplifySvgDocument(res.activeText, { detail: 100, collinearDeg: 0, minSizeMm: 0, closeGapMm: 0 });
              setManualPaths(parsedVar.paths);
            } catch {
              setManualPaths(null);
            }
          }
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)));
    } else if (asset.kind === 'image') {
      void loadAssetImageUrl(asset).then((url) => setImageUrl(url));
    } else if (asset.kind === 'part' && asset.ext !== 'krno' && asset.ext !== 'gcad' && asset.ext !== 'json') {
      setPartLoading(true);
      void loadPartPreviewSolids(asset)
        .then((solids) => {
          setPartSolids(solids);
        })
        .catch((err) => setError(err instanceof Error ? err.message : String(err)))
        .finally(() => setPartLoading(false));
    }
  }, [asset.id, asset.kind, asset.ext, asset.activeVariantId]);

  // Auto-capture missing thumbnail once 3D part preview mounts
  useEffect(() => {
    if (asset.kind !== 'part' || asset.thumbnail || !partSolids || !partCanvasRef.current) return;
    const t = window.setTimeout(() => {
      partCanvasRef.current?.toBlob((blob) => {
        if (blob) void savePartThumbnail(asset.id, blob);
      }, 'image/png');
    }, 120);
    return () => window.clearTimeout(t);
  }, [asset.id, asset.kind, asset.thumbnail, partSolids, savePartThumbnail]);

  const liveSvgResult = useMemo(() => {
    if (asset.kind !== 'svg' || !rawOriginalSvg) return null;
    try {
      const base = simplifySvgDocument(rawOriginalSvg, svgEditOpts);
      if (!manualPaths) return base;
      const analyzed = analyzeSvgPolylines(manualPaths, base.widthMm, base.heightMm);
      return {
        ...base,
        paths: analyzed.paths,
        simplifiedSvg: analyzed.simplifiedSvg,
        simplifiedSegmentCount: analyzed.simplifiedSegmentCount,
        simplifiedPointCount: analyzed.simplifiedPointCount,
        closedLoopCount: analyzed.closedLoopCount,
        openPathCount: analyzed.openPathCount,
      };
    } catch {
      return null;
    }
  }, [asset.kind, rawOriginalSvg, svgEditOpts, manualPaths]);

  const pushSvgUndo = () => {
    setUndoStack((s) => [...s.slice(-99), { opts: { ...svgEditOpts }, manualPaths }]);
    setRedoStack([]);
  };

  const handleSavedPathsCommit = (nextPaths: SvgPolyline[]) => {
    pushSvgUndo();
    setManualPaths(nextPaths);
  };

  const handleSavedOptionsChange = (patch: Partial<typeof DEFAULT_EDIT_OPTS>) => {
    pushSvgUndo();
    setManualPaths(null);
    setSvgEditOpts((prev) => ({ ...prev, ...patch }));
  };

  const handleSavedUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1]!;
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, { opts: { ...svgEditOpts }, manualPaths }]);
    setSvgEditOpts(prev.opts);
    setManualPaths(prev.manualPaths);
  };

  const handleSavedRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1]!;
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, { opts: { ...svgEditOpts }, manualPaths }]);
    setSvgEditOpts(next.opts);
    setManualPaths(next.manualPaths);
  };

  useEffect(() => {
    if (asset.kind !== 'svg') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleSavedUndo();
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        handleSavedRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  const handleSaveVariant = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveSvgVariant(asset.id, {
        name: variantName || undefined,
        options: svgEditOpts,
        customPaths: manualPaths ?? liveSvgResult?.paths,
      });
      setVariantName('');
      setEditingFromOriginal(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAsNewAsset = async () => {
    if (!liveSvgResult) return;
    setBusy(true);
    setError(null);
    try {
      const baseTitle = (nameDraft || asset.name).trim() || asset.name;
      const customName = variantName.trim();
      const newName = customName || `${baseTitle} (${liveSvgResult.simplifiedSegmentCount} lines)`;
      await saveSvgAsNewAsset({
        name: newName,
        svgText: liveSvgResult.simplifiedSvg,
        widthMm: liveSvgResult.widthMm,
        heightMm: liveSvgResult.heightMm,
        paths: liveSvgResult.paths,
      });
      setVariantName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (asset.kind === 'svg' && liveSvgResult) {
      onLiveSvgChange?.({
        targetId: asset.id,
        paths: liveSvgResult.paths,
        widthMm: liveSvgResult.widthMm,
        heightMm: liveSvgResult.heightMm,
      });
    } else {
      onLiveSvgChange?.(null);
    }
  }, [asset.kind, asset.id, liveSvgResult, onLiveSvgChange]);

  useEffect(() => () => onLiveSvgChange?.(null), [onLiveSvgChange]);

  const handlePlace = async () => {
    setBusy(true);
    setError(null);
    try {
      await placeSavedAssetInWorkspace(
        asset.id,
        liveSvgResult ? { svgOverrideResult: liveSvgResult } : undefined,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStartNewEditFromOriginal = () => {
    pushSvgUndo();
    setEditingFromOriginal(true);
    setManualPaths(null);
    setSvgEditOpts({ ...DEFAULT_EDIT_OPTS });
    setVariantName('');
  };

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: 'grid',
        gridTemplateColumns: wide ? `minmax(0, 1fr) 7px ${rightWidth}px` : 'minmax(0, 1fr)',
        gridTemplateRows: wide ? 'minmax(0, 1fr)' : 'minmax(260px, 1fr) auto',
        gap: wide ? 4 : 10,
        overflow: 'hidden',
      }}
    >
      {/* Left: full top-to-bottom SVG editor / Image preview / 3D preview */}
      <div style={{ minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {asset.kind === 'svg' && liveSvgResult ? (
          <SvgVectorEditor
            fillHeight
            originalPaths={liveSvgResult.originalPaths}
            paths={liveSvgResult.paths}
            widthMm={liveSvgResult.widthMm}
            heightMm={liveSvgResult.heightMm}
            showOriginalOverlay={showOriginalOverlay}
            canUndo={undoStack.length > 0}
            canRedo={redoStack.length > 0}
            onUndo={handleSavedUndo}
            onRedo={handleSavedRedo}
            onCommitPaths={handleSavedPathsCommit}
          />
        ) : null}

        {asset.kind === 'image' && imageUrl ? (
          <div style={{ ...previewBoxStyle, flex: 1, minHeight: 0, overflow: 'hidden', gap: 8 }}>
            <div style={{ flex: 1, minHeight: 0, width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
              <img
                src={imageUrl}
                alt={asset.name}
                style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', borderRadius: 6 }}
              />
            </div>
            {asset.pixelWidth && asset.pixelHeight ? (
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), flex: 'none' }}>
                {asset.pixelWidth} × {asset.pixelHeight} px
              </div>
            ) : null}
          </div>
        ) : null}

        {asset.kind === 'part' ? (
          <div style={{ ...previewBoxStyle, flex: 1, minHeight: 0, overflow: 'hidden', alignItems: 'stretch' }}>
            {partLoading ? (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', color: cssVar('text-muted'), fontSize: 13 }}>
                {t('paf.assets.loading3dPreview')}
              </div>
            ) : partSolids && partSolids.length > 0 ? (
              <Part3dPreview solids={partSolids} canvasRef={partCanvasRef} fillHeight />
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', color: cssVar('text-muted'), fontSize: 12.5 }}>
                {t('paf.assets.savedPartBefore')}
                <code style={{ margin: '0 4px' }}>.{asset.ext || 'krno'}</code>
                {t('paf.assets.savedPartAfter')}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {wide ? (
        <div
          role="separator"
          aria-label={t('paf.assets.resizeToolPaneAria')}
          aria-orientation="vertical"
          className="gcad-assets-resizer"
          onPointerDown={onStartResizeRight}
          style={paneDividerStyle}
        >
          <div style={paneDividerLineStyle} />
        </div>
      ) : null}

      {/* Right inspector column: name, cloud/delete, versions, controls, save/export/place */}
      <div
        style={{
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          overflow: 'hidden',
        }}
      >
        <div
          className="gcad-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            paddingRight: 2,
          }}
        >
          {/* Asset Name, Metadata, Cloud Sync & Delete */}
          <div style={{ ...controlsCardStyle, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input
              type="text"
              value={nameDraft}
              aria-label={t('paf.assets.assetNameAria')}
              onChange={(e) => setNameDraft(e.target.value)}
              onBlur={() => {
                if (nameDraft.trim() && nameDraft.trim() !== asset.name) {
                  void renameAsset(asset.id, nameDraft);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              style={{ ...textInputStyle, width: '100%', fontWeight: 700, fontSize: 13.5 }}
            />

            <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
              {asset.filename} · {formatBytes(asset.sizeBytes)}
              {asset.kind === 'svg' && asset.originalSegmentCount !== undefined
                ? t('paf.assets.origLines', { count: asset.originalSegmentCount })
                : ''}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={syncing}
                onClick={() => void toggleAssetCloudSync(asset.id)}
                style={{
                  ...cloudChipStyle(Boolean(asset.cloudSynced)),
                  flex: 1,
                  justifyContent: 'center',
                  cursor: syncing ? 'wait' : 'pointer',
                }}
                title={
                  !user
                    ? t('paf.assets.signInToSync')
                    : asset.cloudSynced
                      ? t('paf.assets.syncedKeepLocalTitle')
                      : t('paf.assets.localOnlySyncTitle')
                }
              >
                {asset.cloudSynced ? <Cloud size={12} /> : <CloudOff size={12} />}
                <span>
                  {syncing
                    ? asset.cloudSynced
                      ? t('paf.assets.removing')
                      : t('paf.pp.syncing')
                    : asset.cloudSynced
                      ? t('paf.assets.cloudSynced')
                      : t('paf.assets.syncToCloud')}
                </span>
              </button>

              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  style={{ ...dangerBtnStyle, height: 30 }}
                  title={t('paf.assets.deleteAssetTitle')}
                >
                  <Trash2 size={13} />
                </button>
              ) : (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => void deleteAsset(asset.id)}
                    style={{ ...dangerBtnStyle, height: 30, background: cssVar('danger-soft'), fontWeight: 700 }}
                  >
                    {t('common.delete')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    style={{ ...secondaryBtnStyle, height: 30, padding: '0 8px' }}
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              )}
            </div>
          </div>

          {asset.kind === 'svg' && liveSvgResult ? (
            <>
              {/* Non-destructive Original + Variants selector */}
              <div style={{ ...variantPanelStyle, padding: '10px 12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                  <span style={fieldLabelStyle}>{t('paf.assets.savedVersions')}</span>
                  <button type="button" onClick={handleStartNewEditFromOriginal} style={miniAccentBtnStyle}>
                    <Sparkles size={11} />
                    <span>{t('paf.assets.newFromOriginal')}</span>
                  </button>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 7 }}>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingFromOriginal(false);
                      setSvgEditOpts({ detail: 100, collinearDeg: 0, minSizeMm: 0, closeGapMm: 0.05 });
                      void setActiveSvgVariant(asset.id, null);
                    }}
                    style={versionPillStyle(!editingFromOriginal && !asset.activeVariantId)}
                  >
                    {t('paf.assets.originalCount', {
                      count: asset.originalSegmentCount ?? liveSvgResult.originalSegmentCount,
                    })}
                  </button>
                  {(asset.variants ?? []).map((v) => {
                    const isActive = !editingFromOriginal && asset.activeVariantId === v.id;
                    return (
                      <span key={v.id} style={versionPillWrapStyle(isActive)}>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingFromOriginal(false);
                            setSvgEditOpts({
                              detail: v.detail,
                              collinearDeg: v.collinearDeg,
                              minSizeMm: v.minSizeMm,
                              closeGapMm: v.closeGapMm,
                            });
                            void setActiveSvgVariant(asset.id, v.id);
                          }}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'inherit',
                            font: 'inherit',
                            cursor: 'pointer',
                            padding: '0 6px 0 8px',
                            height: 26,
                          }}
                        >
                          {v.name}
                        </button>
                        <button
                          type="button"
                          aria-label={t('paf.pp.deleteItem', { name: v.name })}
                          onClick={() => void deleteSvgVariant(asset.id, v.id)}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: cssVar('text-muted'),
                            cursor: 'pointer',
                            padding: '0 6px 0 2px',
                            height: 26,
                          }}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>

              <SvgSimplifyControls
                opts={svgEditOpts}
                originalSegments={liveSvgResult.originalSegmentCount}
                simplifiedSegments={liveSvgResult.simplifiedSegmentCount}
                closedLoops={liveSvgResult.closedLoopCount}
                openPaths={liveSvgResult.openPathCount}
                widthMm={liveSvgResult.widthMm}
                heightMm={liveSvgResult.heightMm}
                showOriginalOverlay={showOriginalOverlay}
                onToggleOriginalOverlay={setShowOriginalOverlay}
                onChange={handleSavedOptionsChange}
                onResetOriginal={() =>
                  handleSavedOptionsChange({ detail: 100, collinearDeg: 0, minSizeMm: 0, closeGapMm: 0.05 })
                }
              />

              <div style={{ ...controlsCardStyle, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={fieldLabelStyle}>{t('paf.assets.saveEditHeading')}</span>
                <input
                  type="text"
                  value={variantName}
                  onChange={(e) => setVariantName(e.target.value)}
                  placeholder={t('paf.assets.variantNamePlaceholder', { count: liveSvgResult.simplifiedSegmentCount })}
                  style={{ ...textInputStyle, width: '100%' }}
                />
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveVariant()}
                    title={t('paf.assets.saveVersionTitle')}
                    style={{ ...secondaryBtnStyle, flex: 1, justifyContent: 'center', minWidth: 0 }}
                  >
                    <Save size={13} />
                    <span>{t('paf.assets.saveVersion')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveAsNewAsset()}
                    title={t('paf.assets.saveAsNewTitle')}
                    style={{ ...secondaryBtnStyle, flex: 1, justifyContent: 'center', minWidth: 0 }}
                  >
                    <Copy size={13} />
                    <span>{t('paf.assets.saveAsNew')}</span>
                  </button>
                </div>
              </div>
            </>
          ) : null}

          {error ? <div style={errorBannerStyle}>{error}</div> : null}
        </div>

        <div
          style={{
            flex: 'none',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            paddingTop: 8,
            borderTop: `1px solid ${cssVar('border-muted')}`,
          }}
        >
          {asset.kind === 'svg' && liveSvgResult ? (
            <button
              type="button"
              onClick={() => exportSvgTextToFile(nameDraft || asset.name, liveSvgResult.simplifiedSvg)}
              style={{ ...secondaryBtnStyle, width: '100%', justifyContent: 'center' }}
              title={t('paf.assets.exportSvgTitle')}
            >
              <Download size={14} />
              <span>{t('paf.assets.exportEditedSvg')}</span>
            </button>
          ) : null}
          {asset.kind === 'part' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError(null);
                void openPartAssetAsDesign(asset.id)
                  .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                  .finally(() => setBusy(false));
              }}
              style={{ ...secondaryBtnStyle, width: '100%', justifyContent: 'center' }}
            >
              <span>
                {asset.ext === 'krno' || asset.ext === 'gcad' || asset.ext === 'json'
                  ? t('paf.assets.openAsDesign')
                  : t('paf.assets.openInNewDesign')}
              </span>
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePlace()}
            style={{ ...primaryBtnStyle, width: '100%', justifyContent: 'center' }}
          >
            <span>{asset.kind === 'part' ? t('paf.assets.addToWorkspace') : t('paf.assets.placeOnFacePlane')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* SVG Vector Simplification Controls                                         */
/* -------------------------------------------------------------------------- */

function SvgSimplifyControls({
  opts,
  originalSegments,
  simplifiedSegments,
  closedLoops,
  openPaths,
  widthMm,
  heightMm,
  showOriginalOverlay,
  onToggleOriginalOverlay,
  onChange,
  onResetOriginal,
}: {
  opts: typeof DEFAULT_EDIT_OPTS;
  originalSegments: number;
  simplifiedSegments: number;
  closedLoops: number;
  openPaths: number;
  widthMm: number;
  heightMm: number;
  showOriginalOverlay: boolean;
  onToggleOriginalOverlay: (show: boolean) => void;
  onChange: (patch: Partial<typeof DEFAULT_EDIT_OPTS>) => void;
  onResetOriginal: () => void;
}) {
  const t = useT();
  const reductionPct =
    originalSegments > 0 ? Math.max(0, Math.round((1 - simplifiedSegments / originalSegments) * 100)) : 0;

  return (
    <div style={controlsCardStyle}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: cssVar('text') }}>
          <span>{t('paf.assets.linesCount', { count: simplifiedSegments })}</span>
          <span style={{ color: cssVar('text-muted'), fontWeight: 400 }}>
            {' '}
            {t('paf.assets.fromOrig', { count: originalSegments })}
            {reductionPct > 0 ? `, -${reductionPct}%` : ''}) ·{' '}
            {closedLoops === 1
              ? t('paf.assets.closedLoopOne')
              : t('paf.assets.closedLoopMany', { count: closedLoops })}
            {openPaths > 0 ? t('paf.assets.openCount', { count: openPaths }) : ''} · {widthMm.toFixed(1)} × {heightMm.toFixed(1)} mm
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: cssVar('text-faint'), cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={showOriginalOverlay}
              onChange={(e) => onToggleOriginalOverlay(e.target.checked)}
              style={{ accentColor: cssVar('accent') }}
            />
            <span>{t('paf.assets.compareOriginal')}</span>
          </label>
          <button type="button" onClick={onResetOriginal} style={miniBtnStyle} title={t('paf.assets.restoreOriginalTitle')}>
            <RotateCcw size={11} />
            <span>{t('paf.assets.originalDetail')}</span>
          </button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10, marginTop: 10 }}>
        <label style={sliderRowStyle}>
          <div style={sliderLabelStyle}>
            <span>{t('paf.assets.resolutionLabel')}</span>
            <strong>{opts.detail}%</strong>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={opts.detail}
            onChange={(e) => onChange({ detail: Number(e.target.value) })}
            style={{ width: '100%', accentColor: cssVar('accent') }}
          />
        </label>

        <label style={sliderRowStyle}>
          <div style={sliderLabelStyle}>
            <span>{t('paf.assets.mergeStraight')}</span>
            <strong>{opts.collinearDeg}°</strong>
          </div>
          <input
            type="range"
            min={0}
            max={15}
            step={1}
            value={opts.collinearDeg}
            onChange={(e) => onChange({ collinearDeg: Number(e.target.value) })}
            style={{ width: '100%', accentColor: cssVar('accent') }}
          />
        </label>

        <label style={sliderRowStyle}>
          <div style={sliderLabelStyle}>
            <span>{t('paf.assets.closeGaps')}</span>
            <strong>{opts.closeGapMm.toFixed(2)} mm</strong>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={opts.closeGapMm}
            onChange={(e) => onChange({ closeGapMm: Number(e.target.value) })}
            style={{ width: '100%', accentColor: cssVar('accent') }}
          />
        </label>

        <label style={sliderRowStyle}>
          <div style={sliderLabelStyle}>
            <span>{t('paf.assets.filterSpecks')}</span>
            <strong>{opts.minSizeMm.toFixed(1)} mm</strong>
          </div>
          <input
            type="range"
            min={0}
            max={5}
            step={0.2}
            value={opts.minSizeMm}
            onChange={(e) => onChange({ minSizeMm: Number(e.target.value) })}
            style={{ width: '100%', accentColor: cssVar('accent') }}
          />
        </label>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Interactive 3D Part Preview extracted to ./PartPreviewCanvas.tsx          */

/* -------------------------------------------------------------------------- */
/* Styles                                                                     */
/* -------------------------------------------------------------------------- */

const WIN_RESIZE_HANDLES: ReadonlyArray<{ dir: ResizeDir; style: CSSProperties }> = [
  { dir: 'n', style: { top: -3, left: 10, right: 10, height: 6, cursor: 'ns-resize' } },
  { dir: 's', style: { bottom: -3, left: 10, right: 10, height: 6, cursor: 'ns-resize' } },
  { dir: 'w', style: { left: -3, top: 10, bottom: 10, width: 6, cursor: 'ew-resize' } },
  { dir: 'e', style: { right: -3, top: 10, bottom: 10, width: 6, cursor: 'ew-resize' } },
  { dir: 'nw', style: { top: -4, left: -4, width: 12, height: 12, cursor: 'nwse-resize' } },
  { dir: 'ne', style: { top: -4, right: -4, width: 12, height: 12, cursor: 'nesw-resize' } },
  { dir: 'sw', style: { bottom: -4, left: -4, width: 12, height: 12, cursor: 'nesw-resize' } },
  { dir: 'se', style: { bottom: -4, right: -4, width: 12, height: 12, cursor: 'nwse-resize' } },
];

const backdropStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 210,
  background: 'rgba(0, 0, 0, 0.08)',
  overscrollBehavior: 'contain',
};

const shellStyle: CSSProperties = {
  borderRadius: 12,
  background: cssVar('surface-solid'),
  border: `1px solid ${cssVar('border-strong')}`,
  boxShadow: cssVar('shadow'),
  color: cssVar('text'),
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  padding: '10px 16px',
  borderBottom: `1px solid ${cssVar('border-muted')}`,
  flexWrap: 'wrap',
};

const headerIconWrap: CSSProperties = {
  width: 34,
  height: 34,
  borderRadius: 9,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: cssVar('accent-soft'),
  border: `1px solid ${cssVar('accent-border')}`,
  color: cssVar('accent'),
  flex: 'none',
};

const closeBtnStyle: CSSProperties = {
  width: 32,
  height: 32,
  borderRadius: 8,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-faint'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

const primaryBtnStyle: CSSProperties = {
  height: 34,
  padding: '0 13px',
  borderRadius: 8,
  border: `1px solid ${cssVar('accent')}`,
  background: cssVar('accent'),
  color: cssVar('accent-text'),
  fontSize: 12.5,
  fontWeight: 600,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  cursor: 'pointer',
};

const secondaryBtnStyle: CSSProperties = {
  height: 34,
  padding: '0 12px',
  borderRadius: 8,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  fontSize: 12.5,
  fontWeight: 500,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  cursor: 'pointer',
};

const dangerBtnStyle: CSSProperties = {
  height: 34,
  padding: '0 10px',
  borderRadius: 8,
  border: `1px solid ${cssVar('danger-border')}`,
  background: 'transparent',
  color: cssVar('danger'),
  fontSize: 12,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  cursor: 'pointer',
};

const searchWrapStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: 30,
  padding: '0 8px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  display: 'flex',
  alignItems: 'center',
  gap: 6,
};

const searchInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: 'none',
  background: 'transparent',
  outline: 'none',
  color: cssVar('text'),
  fontSize: 12,
};

function iconToggleStyle(active: boolean): CSSProperties {
  return {
    width: 30,
    height: 30,
    borderRadius: 7,
    border: `1px solid ${active ? cssVar('accent-border') : cssVar('border')}`,
    background: active ? cssVar('accent-soft') : cssVar('section-bg'),
    color: active ? cssVar('accent') : cssVar('text-muted'),
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
  };
}

const cornerBadgeStyle: CSSProperties = {
  position: 'absolute',
  top: 5,
  left: 5,
  padding: '1px 5px',
  borderRadius: 4,
  background: 'rgba(16,17,20,0.78)',
  color: '#ebe6df',
  fontSize: 9.5,
  fontWeight: 700,
  letterSpacing: '0.04em',
};

const stagedBadgeStyle: CSSProperties = {
  padding: '2px 8px',
  borderRadius: 999,
  background: cssVar('accent-soft'),
  border: `1px solid ${cssVar('accent-border')}`,
  color: cssVar('accent'),
  fontSize: 11,
  fontWeight: 700,
};

const fieldLabelStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: cssVar('text-muted'),
};

const textInputStyle: CSSProperties = {
  height: 34,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 13,
  outline: 'none',
};

const previewBoxStyle: CSSProperties = {
  padding: 12,
  borderRadius: 10,
  background: '#14161b',
  border: `1px solid ${cssVar('border')}`,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
};

const controlsCardStyle: CSSProperties = {
  padding: '12px 14px',
  borderRadius: 10,
  background: cssVar('section-bg'),
  border: `1px solid ${cssVar('border-muted')}`,
};

const sliderRowStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
};

const sliderLabelStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  fontSize: 11.5,
  color: cssVar('text-faint'),
};

const miniBtnStyle: CSSProperties = {
  height: 24,
  padding: '0 8px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('chrome'),
  color: cssVar('text-faint'),
  fontSize: 11,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  cursor: 'pointer',
};

const miniAccentBtnStyle: CSSProperties = {
  ...miniBtnStyle,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontWeight: 600,
};

const variantPanelStyle: CSSProperties = {
  padding: '10px 12px',
  borderRadius: 10,
  background: cssVar('section-bg'),
  border: `1px solid ${cssVar('border-muted')}`,
};

function versionPillStyle(active: boolean): CSSProperties {
  return {
    height: 26,
    padding: '0 10px',
    borderRadius: 6,
    border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
    background: active ? cssVar('accent-soft') : cssVar('chrome'),
    color: active ? cssVar('accent') : cssVar('text'),
    fontSize: 11.5,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
  };
}

function versionPillWrapStyle(active: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    borderRadius: 6,
    border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
    background: active ? cssVar('accent-soft') : cssVar('chrome'),
    color: active ? cssVar('accent') : cssVar('text'),
    fontSize: 11.5,
    fontWeight: active ? 600 : 500,
  };
}

function cloudChipStyle(synced: boolean): CSSProperties {
  return {
    height: 30,
    padding: '0 10px',
    borderRadius: 999,
    border: `1px solid ${synced ? cssVar('accent-border') : cssVar('border')}`,
    background: synced ? cssVar('accent-soft') : cssVar('section-bg'),
    color: synced ? cssVar('accent') : cssVar('text-muted'),
    fontSize: 11.5,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
  };
}

const errorBannerStyle: CSSProperties = {
  padding: '8px 12px',
  borderRadius: 8,
  background: cssVar('danger-soft'),
  border: `1px solid ${cssVar('danger-border')}`,
  color: cssVar('danger'),
  fontSize: 12,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
};

const cardActionBtnStyle: CSSProperties = {
  width: 20,
  height: 20,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 5,
  background: cssVar('chrome'),
  color: cssVar('text-muted'),
  cursor: 'pointer',
  opacity: 0,
  transition: 'opacity 120ms ease, background 120ms ease',
};

const paneDividerStyle: CSSProperties = {
  width: 7,
  flex: 'none',
  display: 'flex',
  alignItems: 'stretch',
  justifyContent: 'center',
  cursor: 'col-resize',
  touchAction: 'none',
  userSelect: 'none',
};

const paneDividerLineStyle: CSSProperties = {
  width: 1,
  background: cssVar('border-muted'),
  transition: 'background 120ms ease, opacity 120ms ease',
};

function StagedPartLoadingPanel({
  filename,
  byteLength,
  startedAt,
  progress,
  canInsertNow,
  onInsertNow,
  onOpenInNewDesign,
  onCancel,
}: {
  filename: string;
  byteLength: number;
  startedAt?: number;
  progress?: PreviewProgressInfo | null;
  canInsertNow?: boolean;
  onInsertNow?: () => void;
  onOpenInNewDesign?: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  const elapsedSec = Math.max(0, Math.floor((now - (startedAt ?? now)) / 1000));
  const mm = Math.floor(elapsedSec / 60);
  const ss = String(elapsedSec % 60).padStart(2, '0');
  const sizeMb = byteLength > 0 ? byteLength / (1024 * 1024) : 0;
  const sizeLabel =
    sizeMb >= 1
      ? `${sizeMb.toFixed(1)} MB`
      : byteLength > 0
        ? `${Math.max(1, Math.round(byteLength / 1024))} KB`
        : '';

  const phaseText = (() => {
    if (!progress) return t('paf.assets.parsing3d');
    if (progress.currentName && progress.phase === 'parsing') return progress.currentName;
    if (progress.phase === 'parsing') return t('paf.assets.parsingStep');
    if (progress.phase === 'tessellating' && progress.total > 0) {
      const label = progress.currentName ? ` · ${progress.currentName}` : '';
      return t('paf.assets.tessellatingBody', { done: progress.done, total: progress.total, label });
    }
    return t('paf.assets.finalizingPreview');
  })();

  const determinate = Boolean(progress && progress.phase === 'tessellating' && progress.total > 0);
  const pct = determinate ? Math.max(5, Math.min(100, Math.round(progress!.percent))) : 0;

  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        padding: '24px 20px',
        textAlign: 'center',
      }}
    >
      <style>{`
        @keyframes gcad-step-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes gcad-step-indet {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(260%); }
        }
      `}</style>
      <div
        aria-hidden="true"
        style={{
          width: 28,
          height: 28,
          borderRadius: '50%',
          border: `2.5px solid ${cssVar('border-strong')}`,
          borderTopColor: cssVar('accent'),
          animation: 'gcad-step-spin 0.85s linear infinite',
        }}
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, maxWidth: 360 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>
          {filename}
          {sizeLabel ? (
            <span style={{ fontWeight: 400, color: cssVar('text-muted') }}> · {sizeLabel}</span>
          ) : null}
        </div>
        <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
          {phaseText} <span style={{ color: cssVar('text-faint') }}>({mm}:{ss})</span>
        </div>
      </div>

      <div
        style={{
          width: '100%',
          maxWidth: 280,
          height: 6,
          borderRadius: 999,
          background: cssVar('chrome-inset'),
          border: `1px solid ${cssVar('border')}`,
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {determinate ? (
          <div
            style={{
              width: `${pct}%`,
              height: '100%',
              background: cssVar('accent'),
              borderRadius: 999,
              transition: 'width 180ms ease',
            }}
          />
        ) : (
          <div
            style={{
              width: '38%',
              height: '100%',
              background: cssVar('accent'),
              borderRadius: 999,
              animation: 'gcad-step-indet 1.35s ease-in-out infinite',
            }}
          />
        )}
      </div>

      {sizeMb >= 10 ? (
        <div style={{ fontSize: 11, color: cssVar('text-faint'), maxWidth: 320, lineHeight: 1.45 }}>
          {t('paf.assets.largeStepNote')}
        </div>
      ) : null}

      <div style={{ display: 'flex', gap: 8, marginTop: 2, flexWrap: 'wrap', justifyContent: 'center' }}>
        {onInsertNow ? (
          <button
            type="button"
            disabled={!canInsertNow}
            onClick={onInsertNow}
            style={{
              padding: '5px 14px',
              borderRadius: 6,
              border: `1px solid ${cssVar('accent')}`,
              background: cssVar('accent'),
              color: '#fff',
              fontSize: 12,
              fontWeight: 600,
              cursor: canInsertNow ? 'pointer' : 'not-allowed',
              opacity: canInsertNow ? 1 : 0.55,
              fontFamily: 'inherit',
            }}
          >
            {t('paf.assets.insertNowSkipPreview')}
          </button>
        ) : null}
        {onOpenInNewDesign ? (
          <button
            type="button"
            disabled={!canInsertNow}
            onClick={onOpenInNewDesign}
            style={{
              padding: '5px 14px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('section-bg'),
              color: cssVar('text'),
              fontSize: 12,
              fontWeight: 600,
              cursor: canInsertNow ? 'pointer' : 'not-allowed',
              opacity: canInsertNow ? 1 : 0.55,
              fontFamily: 'inherit',
            }}
          >
            {t('paf.assets.openInNewDesign')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onCancel}
          style={{
            padding: '5px 14px',
            borderRadius: 6,
            border: `1px solid ${cssVar('border-strong')}`,
            background: cssVar('section-bg'),
            color: cssVar('text'),
            fontSize: 12,
            fontWeight: 500,
            cursor: 'pointer',
            fontFamily: 'inherit',
          }}
        >
          {t('paf.assets.cancelPreview')}
        </button>
      </div>
    </div>
  );
}
