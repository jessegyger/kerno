/**
 * Print Profiles Manager Window — matches AssetsPage & FusionLibraryPage window chrome:
 * - Comfortable movable, 8-edge resizable window (maximize/restore, Escape)
 * - Styled theme scrollbars and draggable split-pane divider
 * - Proper full-width underlined Tabs (`Printers` | `Filaments`)
 * - Focused left sidebar showing ONLY your saved printers/filaments + `+ Add Printer/Filament`
 * - Right pane shows either the searchable Add-Preset picker OR the clean editor with
 *   styled `▲`/`▼` decimal steppers and an explicit `Save` / `Discard` bar (`Ctrl/Cmd+S`)
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Check,
  Copy,
  Layers,
  Maximize2,
  Minimize2,
  Plus,
  Printer,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import {
  COMMON_NOZZLE_SIZES_MM,
  FILAMENT_FAMILIES,
  FILAMENT_PRESETS,
  PRINTER_PRESETS,
  createDocumentPrintProfile,
  createFilamentFromPreset,
  defaultLayerHeightForNozzle,
  defaultLineWidthForNozzle,
  layerHeightsForNozzle,
  matchesFilamentQuery,
  matchesPrinterQuery,
  type FilamentFamily,
  type FilamentProfile,
  type PrinterProfile,
} from '../print/printProfiles';
import { usePrintProfileStore } from '../session/printProfileStore';
import { useCloudStore } from '../cloud/cloudStore';
import { useOverhangStore } from '../print/overhangAnalysis';
import { PrintProfilesIcon } from './menuChromeIcons';
import { registerPaletteAction } from './paletteActions';
import { toast } from './Toast';
import { cssVar } from './theme';

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

interface WindowRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function defaultWindowRect(): WindowRect {
  const idealW = 1040;
  const idealH = 780;
  if (typeof window === 'undefined') return { x: 40, y: 24, w: idealW, h: idealH };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(Math.min(680, vw - 16), Math.min(idealW, vw - 32));
  const h = Math.max(Math.min(480, vh - 16), Math.min(idealH, vh - 24));
  const x = Math.max(6, Math.round((vw - w) / 2));
  const y = Math.max(6, Math.round((vh - h) / 2));
  return { x, y, w, h };
}

registerPaletteAction({
  id: 'print-profiles',
  label: 'Print Profiles',
  section: 'File',
  keywords: [
    'print',
    'printer',
    'profile',
    'filament',
    'material',
    'nozzle',
    'layer',
    'pla',
    'petg',
    'tpu',
    'abs',
    'asa',
    'bambu',
    'prusa',
    'creality',
    'overture',
    'sainsmart',
  ],
  icon: <PrintProfilesIcon size={15} />,
  run: () => usePrintProfileStore.getState().openPage(),
});

export function PrintProfilesPage() {
  const open = usePrintProfileStore((s) => s.open);
  if (!open) return null;
  return <PrintProfilesPageInner />;
}

function PrintProfilesPageInner() {
  const activeTab = usePrintProfileStore((s) => s.activeTab);
  const addingPreset = usePrintProfileStore((s) => s.addingPreset);
  const printers = usePrintProfileStore((s) => s.printers);
  const materials = usePrintProfileStore((s) => s.materials);
  const cloudSignedIn = useCloudStore((s) => Boolean(s.user));
  const prefsSyncStatus = useCloudStore((s) => s.prefsSyncStatus);
  const lastPrefsSyncedAt = useCloudStore((s) => s.lastPrefsSyncedAt);
  const flushPrefsSync = useCloudStore((s) => s.flushPrefsSync);
  const overhangWarningsEnabled = useOverhangStore((s) => s.warningsEnabled);
  const overhangAlwaysShow = useOverhangStore((s) => s.alwaysShowWarnings);
  const setOverhangWarningsEnabled = useOverhangStore((s) => s.setWarningsEnabled);
  const setOverhangAlwaysShow = useOverhangStore((s) => s.setAlwaysShowWarnings);
  const selectedPrinterId = usePrintProfileStore((s) => s.selectedPrinterId);
  const selectedMaterialId = usePrintProfileStore((s) => s.selectedMaterialId);
  const closePage = usePrintProfileStore((s) => s.closePage);
  const setActiveTab = usePrintProfileStore((s) => s.setActiveTab);
  const setAddingPreset = usePrintProfileStore((s) => s.setAddingPreset);
  const selectPrinter = usePrintProfileStore((s) => s.selectPrinter);
  const selectMaterial = usePrintProfileStore((s) => s.selectMaterial);
  const addPrinterFromPreset = usePrintProfileStore((s) => s.addPrinterFromPreset);
  const addCustomPrinter = usePrintProfileStore((s) => s.addCustomPrinter);
  const updatePrinter = usePrintProfileStore((s) => s.updatePrinter);
  const duplicatePrinter = usePrintProfileStore((s) => s.duplicatePrinter);
  const deletePrinter = usePrintProfileStore((s) => s.deletePrinter);
  const addMaterialFromPreset = usePrintProfileStore((s) => s.addMaterialFromPreset);
  const addCustomMaterial = usePrintProfileStore((s) => s.addCustomMaterial);
  const updateMaterial = usePrintProfileStore((s) => s.updateMaterial);
  const duplicateMaterial = usePrintProfileStore((s) => s.duplicateMaterial);
  const deleteMaterial = usePrintProfileStore((s) => s.deleteMaterial);

  const [maximized, setMaximized] = useState(false);
  const [winRect, setWinRect] = useState<WindowRect>(() => defaultWindowRect());
  const [leftWidth, setLeftWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 320;
    const raw = Number(window.localStorage.getItem('gcad.printProfiles.leftWidth.v3'));
    return Number.isFinite(raw) ? Math.max(250, Math.min(500, raw)) : 320;
  });
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 820px)').matches : false,
  );
  const [savedFilter, setSavedFilter] = useState('');
  const [presetSearch, setPresetSearch] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 820px)');
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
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
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePage();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [closePage]);

  const startWindowMove = (e: ReactPointerEvent<HTMLDivElement>) => {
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

  const startWindowResize = (dir: ResizeDir, e: ReactPointerEvent<HTMLDivElement>) => {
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

  const startResizeLeft = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftWidth;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(250, Math.min(500, Math.round(startW + (ev.clientX - startX))));
      setLeftWidth(next);
      try {
        window.localStorage.setItem('gcad.printProfiles.leftWidth.v3', String(next));
      } catch {
        // Ignore storage restrictions.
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

  const filteredPrinters = useMemo(
    () => printers.filter((p) => matchesPrinterQuery(p, savedFilter)),
    [printers, savedFilter],
  );
  const filteredMaterials = useMemo(
    () => materials.filter((m) => matchesFilamentQuery(m, savedFilter)),
    [materials, savedFilter],
  );
  const filteredPrinterPresets = useMemo(
    () => PRINTER_PRESETS.filter((p) => matchesPrinterQuery(p, presetSearch)),
    [presetSearch],
  );
  const filteredFilamentPresets = useMemo(
    () => FILAMENT_PRESETS.filter((f) => matchesFilamentQuery(f, presetSearch)),
    [presetSearch],
  );

  const selectedPrinter = printers.find((p) => p.id === selectedPrinterId) ?? printers[0] ?? null;
  const selectedMaterial = materials.find((m) => m.id === selectedMaterialId) ?? materials[0] ?? null;

  const isEmptyTab = activeTab === 'printers' ? printers.length === 0 : materials.length === 0;
  const showPresetPicker = addingPreset || isEmptyTab;

  const addPairToCurrentDesign = () => {
    const p = selectedPrinter ?? printers[0];
    if (!p) {
      toast('Add at least one printer first.', { kind: 'info' });
      return;
    }
    const fallbackPreset = FILAMENT_PRESETS.find((f) => f.presetId === 'generic-pla') ?? FILAMENT_PRESETS[0];
    const m = selectedMaterial ?? materials[0] ?? createFilamentFromPreset(fallbackPreset);
    const profile = createDocumentPrintProfile(p, m);
    useDocumentStore.getState().dispatch({
      type: 'doc.addPrintProfile',
      version: 1,
      params: { profile },
      meta: { source: 'ui', label: `Add Print Profile ${p.name} · ${m.name}` },
    });
    toast(`Added "${p.name} · ${m.name}" to Design Settings.`, { kind: 'info' });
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
    <div style={backdropStyle}>
      <style>{`
        .gcad-pp-scroll {
          scrollbar-width: thin;
          scrollbar-color: var(--gcad-border-strong) transparent;
        }
        .gcad-pp-scroll::-webkit-scrollbar { width: 8px; height: 8px; }
        .gcad-pp-scroll::-webkit-scrollbar-track { background: transparent; }
        .gcad-pp-scroll::-webkit-scrollbar-thumb {
          background: var(--gcad-border-strong);
          border-radius: 999px;
          border: 2px solid transparent;
          background-clip: padding-box;
        }
        .gcad-pp-scroll::-webkit-scrollbar-thumb:hover {
          background: var(--gcad-text-muted);
          border: 2px solid transparent;
          background-clip: padding-box;
        }
        .gcad-pp-resizer:hover > div { background: var(--gcad-accent) !important; opacity: 0.75; }
        .gcad-pp-row:hover { background: var(--gcad-hover-fill) !important; }
        .gcad-pp-row:hover .gcad-pp-act,
        .gcad-pp-row:focus-within .gcad-pp-act { opacity: 1 !important; }
        .gcad-pp-preset:hover {
          background: var(--gcad-hover-fill) !important;
          border-color: var(--gcad-accent-border) !important;
        }
        .gcad-pp-step-btn:hover {
          background: var(--gcad-hover-fill) !important;
          color: var(--gcad-text) !important;
        }
        @media (hover: none) { .gcad-pp-act { opacity: 1 !important; } }
      `}</style>

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Print Profiles"
        style={{
          ...shellStyle,
          ...dialogRectStyle,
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

        {/* Draggable Header */}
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
              <SlidersHorizontal size={17} />
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 15.5, fontWeight: 700, color: cssVar('text') }}>Print Profiles</div>
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 1, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span>
                  {printers.length} printer{printers.length === 1 ? '' : 's'} · {materials.length} filament
                  {materials.length === 1 ? '' : 's'}
                </span>
                <span>·</span>
                {cloudSignedIn ? (
                  <>
                    <span
                      style={{
                        color:
                          prefsSyncStatus === 'error'
                            ? '#ef4444'
                            : prefsSyncStatus === 'synced'
                              ? '#22c55e'
                              : cssVar('text-muted'),
                        fontWeight: 500,
                      }}
                    >
                      {prefsSyncStatus === 'syncing'
                        ? 'Syncing…'
                        : prefsSyncStatus === 'error'
                          ? 'Sync error'
                          : prefsSyncStatus === 'synced' && lastPrefsSyncedAt
                            ? `Synced (${new Date(lastPrefsSyncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})`
                            : 'Cloud sync ready'}
                    </span>
                    <button
                      type="button"
                      disabled={prefsSyncStatus === 'syncing'}
                      onClick={() => {
                        void flushPrefsSync();
                      }}
                      title="Sync Print Profiles with your mycad.space cloud account now"
                      style={{
                        border: `1px solid ${cssVar('border')}`,
                        borderRadius: 5,
                        background: cssVar('section-bg'),
                        color: cssVar('text'),
                        fontSize: 10.5,
                        fontWeight: 600,
                        padding: '1px 7px',
                        cursor: prefsSyncStatus === 'syncing' ? 'default' : 'pointer',
                        opacity: prefsSyncStatus === 'syncing' ? 0.6 : 1,
                      }}
                    >
                      {prefsSyncStatus === 'syncing' ? 'Syncing…' : 'Sync Now'}
                    </button>
                  </>
                ) : (
                  <span>saved in browser (sign in on mycad.space to sync)</span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <label
              title="Enable automatic 3D-print overhang heatmap warnings when a Print Profile is active"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                color: cssVar('text-muted'),
                cursor: 'pointer',
                userSelect: 'none',
              }}
            >
              <input
                type="checkbox"
                checked={overhangWarningsEnabled}
                onChange={(e) => setOverhangWarningsEnabled(e.target.checked)}
                style={{ margin: 0, cursor: 'pointer', accentColor: cssVar('accent') }}
              />
              <span>Overhang warnings</span>
            </label>
            <label
              title="Keep overhang warnings visible on printed parts all the time (uncheck to show only during live tool previews)"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                color: overhangWarningsEnabled ? cssVar('text-muted') : cssVar('text-faint'),
                opacity: overhangWarningsEnabled ? 1 : 0.55,
                cursor: overhangWarningsEnabled ? 'pointer' : 'not-allowed',
                userSelect: 'none',
              }}
            >
              <input
                type="checkbox"
                disabled={!overhangWarningsEnabled}
                checked={overhangAlwaysShow}
                onChange={(e) => setOverhangAlwaysShow(e.target.checked)}
                style={{ margin: 0, cursor: overhangWarningsEnabled ? 'pointer' : 'not-allowed', accentColor: cssVar('accent') }}
              />
              <span>Always show</span>
            </label>
            {printers.length > 0 ? (
              <button
                type="button"
                onClick={addPairToCurrentDesign}
                style={secondaryBtnStyle}
                title="Attach the selected printer + filament to the current design's Design Settings"
              >
                <Printer size={14} />
                <span>Add to Design</span>
              </button>
            ) : null}
            {!narrow ? (
              <button
                type="button"
                aria-label={maximized ? 'Restore Print Profiles window' : 'Maximize Print Profiles window'}
                title={maximized ? 'Restore size' : 'Maximize'}
                onClick={() => setMaximized((m) => !m)}
                style={closeBtnStyle}
              >
                {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            ) : null}
            <button type="button" aria-label="Close Print Profiles" onClick={closePage} style={closeBtnStyle}>
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Dedicated full-width Tab Bar */}
        <div
          role="tablist"
          aria-label="Print Profile Categories"
          style={{
            display: 'flex',
            alignItems: 'stretch',
            gap: 2,
            padding: '0 16px',
            borderBottom: `1px solid ${cssVar('border-muted')}`,
            background: cssVar('chrome'),
            flex: 'none',
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'printers'}
            onClick={() => {
              setActiveTab('printers');
              setSavedFilter('');
              setPresetSearch('');
            }}
            style={mainTabStyle(activeTab === 'printers')}
          >
            <Printer size={14} />
            <span>Printers</span>
            <span style={tabCountBadge(activeTab === 'printers')}>{printers.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'materials'}
            onClick={() => {
              setActiveTab('materials');
              setSavedFilter('');
              setPresetSearch('');
            }}
            style={mainTabStyle(activeTab === 'materials')}
          >
            <Layers size={14} />
            <span>Filaments</span>
            <span style={tabCountBadge(activeTab === 'materials')}>{materials.length}</span>
          </button>
        </div>

        {/* Multi-pane body */}
        <div
          style={{
            display: 'flex',
            flex: 1,
            minHeight: 0,
            flexDirection: narrow ? 'column' : 'row',
          }}
        >
          {/* Focused left sidebar: ONLY your saved Printers or Filaments */}
          <div
            style={{
              ...(narrow
                ? { borderBottom: `1px solid ${cssVar('border-muted')}`, maxHeight: '42%' }
                : { width: leftWidth, flex: 'none' }),
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0,
              minWidth: 0,
              background: cssVar('chrome-inset'),
            }}
          >
            <div style={{ padding: '12px 12px 8px', display: 'flex', flexDirection: 'column', gap: 8, flex: 'none' }}>
              <button
                type="button"
                onClick={() => {
                  setPresetSearch('');
                  setAddingPreset(true);
                }}
                style={{ ...primaryBtnStyle, width: '100%', justifyContent: 'center' }}
              >
                <Plus size={14} />
                <span>{activeTab === 'printers' ? 'Add Printer' : 'Add Filament'}</span>
              </button>

              {(activeTab === 'printers' ? printers.length >= 5 : materials.length >= 5) ? (
                <div style={searchWrapStyle}>
                  <Search size={13} color={cssVar('text-muted')} style={{ flex: 'none' }} />
                  <input
                    type="text"
                    value={savedFilter}
                    onChange={(e) => setSavedFilter(e.target.value)}
                    placeholder={activeTab === 'printers' ? 'Filter my printers…' : 'Filter my filaments…'}
                    aria-label={activeTab === 'printers' ? 'Filter my printers' : 'Filter my filaments'}
                    style={searchInputStyle}
                  />
                  {savedFilter ? (
                    <button
                      type="button"
                      aria-label="Clear filter"
                      onClick={() => setSavedFilter('')}
                      style={{ border: 'none', background: 'transparent', color: cssVar('text-muted'), cursor: 'pointer', padding: 0, display: 'inline-flex' }}
                    >
                      <X size={12} />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div
              className="gcad-pp-scroll"
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                padding: '0 12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={listSectionHeaderStyle}>
                <span>{activeTab === 'printers' ? 'My Printers' : 'My Filaments'}</span>
                <span>{activeTab === 'printers' ? printers.length : materials.length}</span>
              </div>

              {activeTab === 'printers' ? (
                filteredPrinters.length > 0 ? (
                  filteredPrinters.map((p) => {
                    const active = !showPresetPicker && selectedPrinter?.id === p.id;
                    return (
                      <div
                        key={p.id}
                        className="gcad-pp-row"
                        onClick={() => selectPrinter(p.id)}
                        style={savedRowStyle(active)}
                      >
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontWeight: 600, fontSize: 13, color: cssVar('text'), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {p.name}
                          </div>
                          <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 2 }}>
                            {p.brand} · {p.bedX}×{p.bedY}×{p.bedZ} · {p.nozzleMm.toFixed(2)} mm · {p.layerHeightMm.toFixed(2)} lh
                          </div>
                        </div>
                        <button
                          type="button"
                          className="gcad-pp-act"
                          title="Duplicate"
                          aria-label={`Duplicate ${p.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            duplicatePrinter(p.id);
                          }}
                          style={rowActionBtnStyle}
                        >
                          <Copy size={13} />
                        </button>
                        <button
                          type="button"
                          className="gcad-pp-act"
                          title="Delete"
                          aria-label={`Delete ${p.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            deletePrinter(p.id);
                          }}
                          style={rowActionBtnStyle}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <div style={{ padding: '12px 10px', fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                    {printers.length === 0
                      ? 'No printers saved yet. Pick one from the presets on the right.'
                      : `No saved printers match "${savedFilter}".`}
                  </div>
                )
              ) : filteredMaterials.length > 0 ? (
                filteredMaterials.map((m) => {
                  const active = !showPresetPicker && selectedMaterial?.id === m.id;
                  return (
                    <div
                      key={m.id}
                      className="gcad-pp-row"
                      onClick={() => selectMaterial(m.id)}
                      style={savedRowStyle(active)}
                    >
                      {m.color ? <span style={swatchDotStyle(m.color, 12)} /> : null}
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: 13, color: cssVar('text'), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {m.name}
                        </div>
                        <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 2 }}>
                          {m.brand} · {m.family} · std {m.clearanceStandardMm.toFixed(2)} mm
                        </div>
                      </div>
                      <button
                        type="button"
                        className="gcad-pp-act"
                        title="Duplicate"
                        aria-label={`Duplicate ${m.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          duplicateMaterial(m.id);
                        }}
                        style={rowActionBtnStyle}
                      >
                        <Copy size={13} />
                      </button>
                      <button
                        type="button"
                        className="gcad-pp-act"
                        title="Delete"
                        aria-label={`Delete ${m.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteMaterial(m.id);
                        }}
                        style={rowActionBtnStyle}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })
              ) : (
                <div style={{ padding: '12px 10px', fontSize: 12, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                  {materials.length === 0
                    ? 'No filaments saved yet. Pick one from the presets on the right.'
                    : `No saved filaments match "${savedFilter}".`}
                </div>
              )}
            </div>
          </div>

          {/* Draggable vertical splitter */}
          {!narrow ? (
            <div
              className="gcad-pp-resizer"
              onPointerDown={startResizeLeft}
              style={{
                width: 7,
                flex: 'none',
                cursor: 'col-resize',
                display: 'flex',
                alignItems: 'stretch',
                justifyContent: 'center',
                background: 'transparent',
              }}
            >
              <div style={{ width: 1, background: cssVar('border-muted'), transition: 'background 0.12s' }} />
            </div>
          ) : null}

          {/* Right pane: Add-Preset picker OR explicit Save/Discard Editor */}
          <main
            className="gcad-pp-scroll"
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              overflowY: 'auto',
              padding: '14px 20px 18px',
            }}
          >
            {showPresetPicker ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 860 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: cssVar('text') }}>
                      {activeTab === 'printers' ? 'Add a Printer' : 'Add a Filament'}
                    </h2>
                    <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2 }}>
                      {activeTab === 'printers'
                        ? 'Search presets (Bambu Lab, Prusa, Creality, Voron, Elegoo, Anycubic, QIDI) — 1 click adds it to My Printers.'
                        : 'Search presets (Generic, Bambu Lab, Overture, SainSmart, Polymaker, Prusament, eSUN) — 1 click adds it to My Filaments.'}
                    </div>
                  </div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <button
                      type="button"
                      onClick={() => {
                        if (activeTab === 'printers') addCustomPrinter();
                        else addCustomMaterial();
                      }}
                      style={secondaryBtnStyle}
                    >
                      <Plus size={13} />
                      <span>Blank Custom</span>
                    </button>
                    {!isEmptyTab ? (
                      <button
                        type="button"
                        onClick={() => setAddingPreset(false)}
                        style={secondaryBtnStyle}
                      >
                        Cancel
                      </button>
                    ) : null}
                  </div>
                </div>

                <div style={{ ...searchWrapStyle, height: 36, maxWidth: 460 }}>
                  <Search size={14} color={cssVar('text-muted')} style={{ flex: 'none' }} />
                  <input
                    type="text"
                    autoFocus
                    value={presetSearch}
                    onChange={(e) => setPresetSearch(e.target.value)}
                    placeholder={
                      activeTab === 'printers'
                        ? 'Search printers (e.g. "bambu a1", "mk4s", "voron", "resin")…'
                        : 'Search filaments (e.g. "sainsmart tpu", "overture pla", "petg")…'
                    }
                    style={{ ...searchInputStyle, fontSize: 13 }}
                  />
                  {presetSearch ? (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setPresetSearch('')}
                      style={{ border: 'none', background: 'transparent', color: cssVar('text-muted'), cursor: 'pointer', padding: 0, display: 'inline-flex' }}
                    >
                      <X size={13} />
                    </button>
                  ) : null}
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
                    gap: 10,
                  }}
                >
                  {activeTab === 'printers'
                    ? filteredPrinterPresets.map((preset) => (
                        <button
                          key={preset.presetId}
                          type="button"
                          className="gcad-pp-preset"
                          onClick={() => {
                            const added = addPrinterFromPreset(preset.presetId);
                            if (added) {
                              toast(`Added ${added.name} to My Printers.`, { kind: 'info' });
                            }
                          }}
                          style={presetCardStyle}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                            <span style={{ fontWeight: 600, fontSize: 13, color: cssVar('text') }}>{preset.name}</span>
                            <span style={addPillStyle}>
                              <Plus size={11} />
                              <span>Add</span>
                            </span>
                          </div>
                          <div style={{ fontSize: 11.5, color: cssVar('text-muted') }}>
                            {preset.bedX} × {preset.bedY} × {preset.bedZ} mm · {preset.nozzleMm} mm · {preset.type.toUpperCase()}
                          </div>
                        </button>
                      ))
                    : filteredFilamentPresets.map((preset) => (
                        <button
                          key={preset.presetId}
                          type="button"
                          className="gcad-pp-preset"
                          onClick={() => {
                            const added = addMaterialFromPreset(preset.presetId);
                            if (added) {
                              toast(`Added ${added.name} to My Filaments.`, { kind: 'info' });
                            }
                          }}
                          style={presetCardStyle}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, width: '100%' }}>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600, fontSize: 13, color: cssVar('text'), minWidth: 0 }}>
                              {preset.color ? <span style={swatchDotStyle(preset.color, 10)} /> : null}
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{preset.name}</span>
                            </span>
                            <span style={addPillStyle}>
                              <Plus size={11} />
                              <span>Add</span>
                            </span>
                          </div>
                          <div style={{ fontSize: 11.5, color: cssVar('text-muted') }}>
                            {preset.family} · std {preset.clearanceStandardMm.toFixed(2)} mm · {preset.shrinkagePct}% shrink
                          </div>
                        </button>
                      ))}
                </div>

                {(activeTab === 'printers' && filteredPrinterPresets.length === 0) ||
                (activeTab === 'materials' && filteredFilamentPresets.length === 0) ? (
                  <div style={{ padding: 20, fontSize: 12.5, color: cssVar('text-muted') }}>
                    No presets match "{presetSearch}". Click <strong>Blank Custom</strong> above to make your own!
                  </div>
                ) : null}
              </div>
            ) : activeTab === 'printers' && selectedPrinter ? (
              <PrinterEditor
                key={selectedPrinter.id}
                printer={selectedPrinter}
                onSave={(patch) => {
                  updatePrinter(selectedPrinter.id, patch);
                  toast(`Saved "${patch.name ?? selectedPrinter.name}".`, { kind: 'info' });
                }}
              />
            ) : activeTab === 'materials' && selectedMaterial ? (
              <FilamentEditor
                key={selectedMaterial.id}
                material={selectedMaterial}
                onSave={(patch) => {
                  updateMaterial(selectedMaterial.id, patch);
                  toast(`Saved "${patch.name ?? selectedMaterial.name}".`, { kind: 'info' });
                }}
              />
            ) : null}
          </main>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Styled Numeric Stepper Input (NEVER native unstyled <input type="number">) */
/* -------------------------------------------------------------------------- */

function StepperInput({
  value,
  onChange,
  step,
  shiftStep,
  min,
  max,
  decimals = 2,
  unit,
  ariaLabel,
}: {
  value: number;
  onChange: (next: number) => void;
  step: number;
  shiftStep?: number;
  min?: number;
  max?: number;
  decimals?: number;
  unit?: string;
  ariaLabel?: string;
}) {
  const format = (v: number) => (decimals > 0 ? v.toFixed(decimals) : String(Math.round(v)));
  const [text, setText] = useState(() => format(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setText(format(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, focused, decimals]);

  const clampAndRound = (raw: number) => {
    let v = Number.isFinite(raw) ? raw : value;
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    return decimals > 0 ? Number(v.toFixed(decimals)) : Math.round(v);
  };

  const applyStep = (dir: 1 | -1, useShift: boolean) => {
    const s = useShift && shiftStep ? shiftStep : step;
    // Exact decimal rounding relative to step avoids floating-point drift (never skips 0.20!)
    const raw = Math.round((value + dir * s) / s) * s;
    const next = clampAndRound(raw);
    onChange(next);
    setText(format(next));
  };

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'stretch',
        height: 32,
        borderRadius: 7,
        border: `1px solid ${focused ? cssVar('accent') : cssVar('border')}`,
        background: cssVar('input-bg'),
        overflow: 'hidden',
      }}
    >
      <input
        type="text"
        inputMode="decimal"
        aria-label={ariaLabel}
        value={text}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          const parsed = Number(text);
          if (Number.isFinite(parsed)) {
            const next = clampAndRound(parsed);
            onChange(next);
            setText(format(next));
          } else {
            setText(format(value));
          }
        }}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          const parsed = Number(raw);
          if (raw.trim() !== '' && raw !== '-' && Number.isFinite(parsed)) {
            onChange(clampAndRound(parsed));
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            applyStep(1, e.shiftKey);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            applyStep(-1, e.shiftKey);
          }
        }}
        style={{
          flex: 1,
          minWidth: 0,
          border: 'none',
          outline: 'none',
          background: 'transparent',
          color: cssVar('text'),
          fontSize: 13,
          fontVariantNumeric: 'tabular-nums',
          padding: '0 6px 0 10px',
        }}
      />
      {unit ? (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            fontSize: 11,
            color: cssVar('text-muted'),
            paddingRight: 6,
            userSelect: 'none',
            flex: 'none',
          }}
        >
          {unit}
        </span>
      ) : null}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          width: 22,
          flex: 'none',
          borderLeft: `1px solid ${cssVar('border-muted')}`,
        }}
      >
        <button
          type="button"
          className="gcad-pp-step-btn"
          aria-label={ariaLabel ? `Increase ${ariaLabel}` : 'Increase'}
          title={shiftStep ? `Up (+${step}, Shift +${shiftStep})` : `Up (+${step})`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => applyStep(1, e.shiftKey)}
          style={stepperBtnStyle}
        >
          ▲
        </button>
        <button
          type="button"
          className="gcad-pp-step-btn"
          aria-label={ariaLabel ? `Decrease ${ariaLabel}` : 'Decrease'}
          title={shiftStep ? `Down (-${step}, Shift -${shiftStep})` : `Down (-${step})`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => applyStep(-1, e.shiftKey)}
          style={{ ...stepperBtnStyle, borderTop: `1px solid ${cssVar('border-muted')}` }}
        >
          ▼
        </button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Editors with explicit Save / Discard + Ctrl/Cmd+S                          */
/* -------------------------------------------------------------------------- */

function PrinterEditor({
  printer,
  onSave,
}: {
  printer: PrinterProfile;
  onSave: (patch: Partial<Omit<PrinterProfile, 'id'>>) => void;
}) {
  const [draft, setDraft] = useState<PrinterProfile>(() => printer);
  const patch = (next: Partial<Omit<PrinterProfile, 'id'>>) =>
    setDraft((prev) => ({ ...prev, ...next }));

  const isDirty = useMemo(() => {
    const keys: (keyof PrinterProfile)[] = [
      'name',
      'brand',
      'model',
      'type',
      'bedX',
      'bedY',
      'bedZ',
      'nozzleMm',
      'layerHeightMm',
      'lineWidthMm',
      'maxOverhangDeg',
      'xyToleranceMm',
    ];
    return keys.some((k) => draft[k] !== printer[k]);
  }, [draft, printer]);

  const commitSave = useCallback(() => {
    if (!isDirty) return;
    const { id: _id, updatedAt: _u, ...rest } = draft;
    onSave(rest);
  }, [draft, isDirty, onSave]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        commitSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commitSave]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 700 }}>
      {/* Explicit Save bar */}
      <div style={editorActionBarStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: cssVar('text'), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {draft.name || 'Untitled Printer'}
          </span>
          {isDirty ? (
            <span style={unsavedBadgeStyle}>Unsaved changes</span>
          ) : (
            <span style={savedBadgeStyle}>
              <Check size={11} />
              <span>Saved</span>
            </span>
          )}
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flex: 'none' }}>
          {isDirty ? (
            <button type="button" onClick={() => setDraft(printer)} style={secondaryBtnStyle}>
              Discard
            </button>
          ) : null}
          <button
            type="button"
            disabled={!isDirty}
            onClick={commitSave}
            style={{
              ...primaryBtnStyle,
              opacity: isDirty ? 1 : 0.45,
              cursor: isDirty ? 'pointer' : 'default',
            }}
            title="Save changes to browser storage (Ctrl/Cmd+S)"
          >
            <Save size={14} />
            <span>Save</span>
          </button>
        </div>
      </div>

      <div style={controlsCardStyle}>
        <div style={cardHeadingStyle}>Identity</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <label style={fieldGroupStyle}>
            <span style={fieldLabelStyle}>Printer Name</span>
            <input
              type="text"
              value={draft.name}
              onChange={(e) => patch({ name: e.target.value })}
              placeholder="e.g. Basement Printer"
              style={textInputStyle}
            />
          </label>
          <div style={grid2Style}>
            <label style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Brand</span>
              <input
                type="text"
                value={draft.brand}
                onChange={(e) => patch({ brand: e.target.value })}
                style={textInputStyle}
              />
            </label>
            <label style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Model</span>
              <input
                type="text"
                value={draft.model}
                onChange={(e) => patch({ model: e.target.value })}
                style={textInputStyle}
              />
            </label>
          </div>
          <div style={fieldGroupStyle}>
            <span style={fieldLabelStyle}>Printer Type</span>
            <div style={{ display: 'inline-flex', gap: 6 }}>
              {(['fdm', 'resin'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={draft.type === t}
                  onClick={() => patch({ type: t })}
                  style={chipBtnStyle(draft.type === t)}
                >
                  {t === 'fdm' ? 'FDM (Filament)' : 'Resin (MSLA / SLA)'}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div style={controlsCardStyle}>
        <div style={cardHeadingStyle}>Build Volume & Extrusion</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={grid3Style}>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Bed X</span>
              <StepperInput
                ariaLabel="Bed X"
                value={draft.bedX}
                onChange={(v) => patch({ bedX: v })}
                step={1}
                shiftStep={10}
                min={10}
                decimals={0}
                unit="mm"
              />
            </div>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Bed Y</span>
              <StepperInput
                ariaLabel="Bed Y"
                value={draft.bedY}
                onChange={(v) => patch({ bedY: v })}
                step={1}
                shiftStep={10}
                min={10}
                decimals={0}
                unit="mm"
              />
            </div>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Bed Z</span>
              <StepperInput
                ariaLabel="Bed Z"
                value={draft.bedZ}
                onChange={(v) => patch({ bedZ: v })}
                step={1}
                shiftStep={10}
                min={10}
                decimals={0}
                unit="mm"
              />
            </div>
          </div>

          <div style={grid2Style}>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>
                {draft.type === 'resin' ? 'XY Pixel Size' : 'Default Nozzle'}
              </span>
              <StepperInput
                ariaLabel="Default Nozzle"
                value={draft.nozzleMm}
                onChange={(v) => patch({ nozzleMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={0.01}
                max={draft.type === 'resin' ? 0.5 : 2}
                decimals={2}
                unit="mm"
              />
              {draft.type === 'fdm' ? (
                <div style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap', marginTop: 3 }}>
                  {COMMON_NOZZLE_SIZES_MM.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => {
                        const prevDefaultLw = defaultLineWidthForNozzle(draft.nozzleMm, draft.brand);
                        const curLw = draft.lineWidthMm;
                        const needsLayer = draft.layerHeightMm > sz * 0.8 || draft.layerHeightMm < sz * 0.15;
                        const needsLineWidth =
                          curLw === undefined ||
                          Math.abs(curLw - prevDefaultLw) < 0.005 ||
                          curLw < sz * 0.8 ||
                          curLw > sz * 1.8;
                        patch({
                          nozzleMm: sz,
                          ...(needsLayer ? { layerHeightMm: defaultLayerHeightForNozzle(sz) } : {}),
                          ...(needsLineWidth ? { lineWidthMm: defaultLineWidthForNozzle(sz, draft.brand) } : {}),
                        });
                      }}
                      style={chipBtnStyle(Math.abs(draft.nozzleMm - sz) < 0.005)}
                    >
                      {sz} mm
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Default Layer Height</span>
              <StepperInput
                ariaLabel="Default Layer Height"
                value={draft.layerHeightMm}
                onChange={(v) => patch({ layerHeightMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={0.01}
                max={1}
                decimals={2}
                unit="mm"
              />
              {draft.type === 'fdm' ? (
                <div style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap', marginTop: 3 }}>
                  {layerHeightsForNozzle(draft.nozzleMm).map((lh) => (
                    <button
                      key={lh}
                      type="button"
                      onClick={() => patch({ layerHeightMm: lh })}
                      style={chipBtnStyle(Math.abs(draft.layerHeightMm - lh) < 0.005)}
                    >
                      {lh.toFixed(2)}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <div style={draft.type === 'fdm' ? grid3Style : grid2Style}>
            {draft.type === 'fdm' ? (
              <div style={fieldGroupStyle}>
                <span style={fieldLabelStyle}>Line Width</span>
                <StepperInput
                  ariaLabel="Line Width"
                  value={draft.lineWidthMm ?? defaultLineWidthForNozzle(draft.nozzleMm, draft.brand)}
                  onChange={(v) => patch({ lineWidthMm: v })}
                  step={0.01}
                  shiftStep={0.05}
                  min={0.05}
                  max={3}
                  decimals={2}
                  unit="mm"
                />
              </div>
            ) : null}
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Max Overhang Angle</span>
              <StepperInput
                ariaLabel="Max Overhang Angle"
                value={draft.maxOverhangDeg}
                onChange={(v) => patch({ maxOverhangDeg: v })}
                step={1}
                shiftStep={5}
                min={15}
                max={80}
                decimals={0}
                unit="°"
              />
            </div>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Machine XY Tolerance</span>
              <StepperInput
                ariaLabel="Machine XY Tolerance"
                value={draft.xyToleranceMm}
                onChange={(v) => patch({ xyToleranceMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={0}
                max={2}
                decimals={2}
                unit="mm"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function FilamentEditor({
  material,
  onSave,
}: {
  material: FilamentProfile;
  onSave: (patch: Partial<Omit<FilamentProfile, 'id'>>) => void;
}) {
  const [draft, setDraft] = useState<FilamentProfile>(() => material);
  const patch = (next: Partial<Omit<FilamentProfile, 'id'>>) =>
    setDraft((prev) => ({ ...prev, ...next }));

  const isDirty = useMemo(() => {
    const keys: (keyof FilamentProfile)[] = [
      'name',
      'brand',
      'family',
      'shrinkagePct',
      'clearanceSnugMm',
      'clearanceStandardMm',
      'clearanceLooseMm',
      'threadTightOffsetMm',
      'threadLooseOffsetMm',
      'elephantFootMm',
      'minWallMm',
      'color',
      'autoApplyColor',
      'notes',
    ];
    return keys.some((k) => draft[k] !== material[k]);
  }, [draft, material]);

  const commitSave = useCallback(() => {
    if (!isDirty) return;
    const { id: _id, updatedAt: _u, ...rest } = draft;
    onSave(rest);
  }, [draft, isDirty, onSave]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        commitSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [commitSave]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 700 }}>
      {/* Explicit Save bar */}
      <div style={editorActionBarStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          {draft.color ? <span style={swatchDotStyle(draft.color, 12)} /> : null}
          <span style={{ fontSize: 15, fontWeight: 700, color: cssVar('text'), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {draft.name || 'Untitled Filament'}
          </span>
          {isDirty ? (
            <span style={unsavedBadgeStyle}>Unsaved changes</span>
          ) : (
            <span style={savedBadgeStyle}>
              <Check size={11} />
              <span>Saved</span>
            </span>
          )}
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flex: 'none' }}>
          {isDirty ? (
            <button type="button" onClick={() => setDraft(material)} style={secondaryBtnStyle}>
              Discard
            </button>
          ) : null}
          <button
            type="button"
            disabled={!isDirty}
            onClick={commitSave}
            style={{
              ...primaryBtnStyle,
              opacity: isDirty ? 1 : 0.45,
              cursor: isDirty ? 'pointer' : 'default',
            }}
            title="Save changes to browser storage (Ctrl/Cmd+S)"
          >
            <Save size={14} />
            <span>Save</span>
          </button>
        </div>
      </div>

      <div style={controlsCardStyle}>
        <div style={cardHeadingStyle}>Filament Identity & Color</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <label style={fieldGroupStyle}>
            <span style={fieldLabelStyle}>Filament Name</span>
            <input
              type="text"
              value={draft.name}
              onChange={(e) => patch({ name: e.target.value })}
              placeholder="e.g. Overture TPU 95A Black"
              style={textInputStyle}
            />
          </label>
          <div style={grid2Style}>
            <label style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Brand</span>
              <input
                type="text"
                value={draft.brand}
                onChange={(e) => patch({ brand: e.target.value })}
                style={textInputStyle}
              />
            </label>
            <label style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Material Family</span>
              <select
                value={draft.family}
                onChange={(e) => patch({ family: e.target.value as FilamentFamily })}
                style={textInputStyle}
              >
                {FILAMENT_FAMILIES.map((fam) => (
                  <option key={fam} value={fam}>
                    {fam}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 10,
              padding: '6px 10px',
              borderRadius: 8,
              background: cssVar('chrome-inset'),
              border: `1px solid ${cssVar('border-muted')}`,
            }}
          >
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <input
                type="color"
                aria-label="Filament color"
                value={draft.color ?? '#6b7280'}
                onChange={(e) => patch({ color: e.target.value })}
                style={{ width: 28, height: 24, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer' }}
              />
              <span style={{ fontSize: 12, color: cssVar('text') }}>Swatch Color</span>
              <span style={{ fontSize: 11, fontFamily: 'monospace', color: cssVar('text-muted') }}>
                {draft.color ?? 'None'}
              </span>
              {draft.color ? (
                <button
                  type="button"
                  onClick={() => patch({ color: undefined, autoApplyColor: false })}
                  style={chipBtnStyle(false)}
                >
                  Clear
                </button>
              ) : null}
            </div>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12,
                color: cssVar('text-muted'),
                cursor: 'pointer',
              }}
              title="When checked, assigning this filament profile to a body automatically colors that body."
            >
              <input
                type="checkbox"
                checked={Boolean(draft.autoApplyColor && draft.color)}
                disabled={!draft.color}
                onChange={(e) => patch({ autoApplyColor: e.target.checked })}
                style={{ margin: 0, accentColor: cssVar('accent') }}
              />
              <span>Auto-color bodies when assigned</span>
            </label>
          </div>
        </div>
      </div>

      <div style={controlsCardStyle}>
        <div style={cardHeadingStyle}>Tolerances & Clearances</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={grid3Style}>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Shrinkage</span>
              <StepperInput
                ariaLabel="Shrinkage"
                value={draft.shrinkagePct}
                onChange={(v) => patch({ shrinkagePct: v })}
                step={0.01}
                shiftStep={0.05}
                min={0}
                max={10}
                decimals={2}
                unit="%"
              />
            </div>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Elephant Foot</span>
              <StepperInput
                ariaLabel="Elephant Foot"
                value={draft.elephantFootMm}
                onChange={(v) => patch({ elephantFootMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={0}
                max={2}
                decimals={2}
                unit="mm"
              />
            </div>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Min Wall</span>
              <StepperInput
                ariaLabel="Min Wall"
                value={draft.minWallMm}
                onChange={(v) => patch({ minWallMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={0.2}
                max={10}
                decimals={2}
                unit="mm"
              />
            </div>
          </div>

          <div style={grid3Style}>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Snug Clearance</span>
              <StepperInput
                ariaLabel="Snug Clearance"
                value={draft.clearanceSnugMm}
                onChange={(v) => patch({ clearanceSnugMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={0}
                max={5}
                decimals={2}
                unit="mm"
              />
            </div>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Standard Clearance</span>
              <StepperInput
                ariaLabel="Standard Clearance"
                value={draft.clearanceStandardMm}
                onChange={(v) => patch({ clearanceStandardMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={0}
                max={5}
                decimals={2}
                unit="mm"
              />
            </div>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Loose Clearance</span>
              <StepperInput
                ariaLabel="Loose Clearance"
                value={draft.clearanceLooseMm}
                onChange={(v) => patch({ clearanceLooseMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={0}
                max={5}
                decimals={2}
                unit="mm"
              />
            </div>
          </div>

          <div style={grid2Style}>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Direct-Thread Tight Offset</span>
              <StepperInput
                ariaLabel="Direct-Thread Tight Offset"
                value={draft.threadTightOffsetMm}
                onChange={(v) => patch({ threadTightOffsetMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={-3}
                max={3}
                decimals={2}
                unit="mm"
              />
            </div>
            <div style={fieldGroupStyle}>
              <span style={fieldLabelStyle}>Direct-Thread Loose Offset</span>
              <StepperInput
                ariaLabel="Direct-Thread Loose Offset"
                value={draft.threadLooseOffsetMm}
                onChange={(v) => patch({ threadLooseOffsetMm: v })}
                step={0.01}
                shiftStep={0.05}
                min={-3}
                max={3}
                decimals={2}
                unit="mm"
              />
            </div>
          </div>

          <label style={fieldGroupStyle}>
            <span style={fieldLabelStyle}>Notes</span>
            <textarea
              value={draft.notes ?? ''}
              onChange={(e) => patch({ notes: e.target.value })}
              rows={2}
              placeholder="Drying tips, speed notes, favorite spool…"
              style={{ ...textInputStyle, height: 'auto', padding: '6px 10px', resize: 'vertical', minHeight: 44 }}
            />
          </label>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Styles (matching AssetsPage.tsx window chrome)                             */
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
  zIndex: 220,
  background: 'rgba(0, 0, 0, 0.14)',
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
  color: cssVar('accent-contrast'),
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
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 12.5,
  fontWeight: 500,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  cursor: 'pointer',
};

const editorActionBarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  paddingBottom: 10,
  borderBottom: `1px solid ${cssVar('border-muted')}`,
  flexWrap: 'wrap',
};

const savedBadgeStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 8px',
  borderRadius: 999,
  fontSize: 11,
  fontWeight: 600,
  color: cssVar('text-muted'),
  background: cssVar('section-bg'),
  border: `1px solid ${cssVar('border-muted')}`,
  flex: 'none',
};

const unsavedBadgeStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: '2px 8px',
  borderRadius: 999,
  fontSize: 11,
  fontWeight: 600,
  color: cssVar('accent'),
  background: cssVar('accent-soft'),
  border: `1px solid ${cssVar('accent-border')}`,
  flex: 'none',
};

function mainTabStyle(active: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 7,
    padding: '10px 16px',
    border: 'none',
    borderBottom: `2px solid ${active ? cssVar('accent') : 'transparent'}`,
    background: 'transparent',
    color: active ? cssVar('text') : cssVar('text-muted'),
    fontSize: 13,
    fontWeight: active ? 700 : 500,
    cursor: 'pointer',
    marginBottom: -1,
  };
}

function tabCountBadge(active: boolean): CSSProperties {
  return {
    fontSize: 11,
    fontWeight: 600,
    padding: '1px 6px',
    borderRadius: 999,
    background: active ? cssVar('accent-soft') : cssVar('section-bg'),
    color: active ? cssVar('accent') : cssVar('text-muted'),
    border: `1px solid ${active ? cssVar('accent-border') : cssVar('border-muted')}`,
  };
}

const searchWrapStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: 32,
  padding: '0 9px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  display: 'flex',
  alignItems: 'center',
  gap: 7,
};

const searchInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: 'none',
  outline: 'none',
  background: 'transparent',
  color: cssVar('text'),
  fontSize: 12.5,
};

const listSectionHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '4px 4px 2px',
  fontSize: 10.5,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  color: cssVar('text-muted'),
};

function savedRowStyle(active: boolean): CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '9px 10px',
    borderRadius: 8,
    border: `1px solid ${active ? cssVar('accent-border') : cssVar('border-muted')}`,
    background: active ? cssVar('accent-soft') : cssVar('section-bg'),
    cursor: 'pointer',
  };
}

const presetCardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 5,
  padding: '11px 12px',
  borderRadius: 9,
  border: `1px solid ${cssVar('border-muted')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  textAlign: 'left',
  cursor: 'pointer',
};

const addPillStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 3,
  padding: '2px 7px',
  borderRadius: 5,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 11,
  fontWeight: 600,
  flex: 'none',
};

const rowActionBtnStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  padding: 4,
  borderRadius: 5,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  opacity: 0.55,
  flex: 'none',
};

const stepperBtnStyle: CSSProperties = {
  flex: 1,
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 7.5,
  lineHeight: '1',
  padding: 0,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const controlsCardStyle: CSSProperties = {
  padding: '12px 14px',
  borderRadius: 10,
  background: cssVar('section-bg'),
  border: `1px solid ${cssVar('border-muted')}`,
};

const cardHeadingStyle: CSSProperties = {
  fontSize: 12,
  fontWeight: 700,
  color: cssVar('text'),
  marginBottom: 9,
};

const fieldGroupStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
};

const fieldLabelStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: cssVar('text-muted'),
};

const textInputStyle: CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  height: 32,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 13,
  outline: 'none',
};

const grid2Style: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  gap: 12,
};

const grid3Style: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  gap: 12,
};

function chipBtnStyle(active: boolean): CSSProperties {
  return {
    border: `1px solid ${active ? cssVar('accent') : cssVar('border')}`,
    background: active ? cssVar('accent-soft') : cssVar('chrome'),
    color: active ? cssVar('accent') : cssVar('text-faint'),
    borderRadius: 6,
    padding: '4px 9px',
    fontSize: 11.5,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
  };
}

function swatchDotStyle(color: string, size: number): CSSProperties {
  return {
    width: size,
    height: size,
    borderRadius: '50%',
    background: color,
    border: '1px solid rgba(255,255,255,0.28)',
    flex: 'none',
  };
}
