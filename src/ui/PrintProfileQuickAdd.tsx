/**
 * Compact draggable dialog for adding or editing a Design Settings Print Profile
 * (1 Printer + 1 or more Filaments, plus quick Nozzle & Layer Height).
 *
 * Rendered into `document.body` via a portal with `pointerEvents: 'auto'` so `<aside>`
 * wrappers never block its controls. Closes only via Escape (when Print Profiles Manager
 * isn't open on top), Cancel/×, Manage…, or OK.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Plus, SlidersHorizontal, X } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import {
  COMMON_NOZZLE_SIZES_MM,
  FILAMENT_PRESETS,
  createDocumentPrintProfile,
  createFilamentFromPreset,
  defaultLayerHeightForNozzle,
  effectiveLayerHeightMm,
  effectiveNozzleMm,
  layerHeightsForNozzle,
  profileMaterials,
  type DocumentPrintProfile,
  type FilamentProfile,
  type FilamentSnapshot,
} from '../print/printProfiles';
import { useT } from '../i18n';
import { usePrintProfileStore } from '../session/printProfileStore';
import { toast } from './Toast';
import { cssVar } from './theme';

export interface PrintProfileQuickAddProps {
  x: number;
  y: number;
  /** Optional bodies to assign immediately after adding the profile to Design Settings. */
  assignBodyIds?: string[];
  /** When provided, edits this existing Design Settings profile instead of adding a new one. */
  editProfile?: DocumentPrintProfile;
  onClose: () => void;
}

const DIALOG_WIDTH = 368;
const DIALOG_EST_HEIGHT = 380;
const EMPTY_DOC_PROFILES: DocumentPrintProfile[] = [];

function clampPos(x: number, y: number): { x: number; y: number } {
  if (typeof window === 'undefined') return { x, y };
  return {
    x: Math.max(8, Math.min(x, window.innerWidth - DIALOG_WIDTH - 8)),
    y: Math.max(8, Math.min(y, window.innerHeight - 120)),
  };
}

function toFilamentSnap(m: FilamentProfile): FilamentSnapshot {
  const { updatedAt: _u, ...snap } = m;
  return { ...snap };
}

export function PrintProfileQuickAdd({
  x,
  y,
  assignBodyIds,
  editProfile,
  onClose,
}: PrintProfileQuickAddProps) {
  const t = useT();
  const savedPrinters = usePrintProfileStore((s) => s.printers);
  const savedMaterials = usePrintProfileStore((s) => s.materials);
  const managerOpen = usePrintProfileStore((s) => s.open);
  const docProfiles = useDocumentStore((s) => s.document.printProfiles ?? EMPTY_DOC_PROFILES);

  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    if (typeof window === 'undefined') return { x, y };
    return {
      x: Math.max(8, Math.min(x, window.innerWidth - DIALOG_WIDTH - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - DIALOG_EST_HEIGHT - 8)),
    };
  });

  // Start unselected when adding; pre-populate when editing an existing Design Settings profile.
  const [selectedPrinterId, setSelectedPrinterId] = useState<string>(() => {
    if (!editProfile) return '';
    if (editProfile.printerId && savedPrinters.some((p) => p.id === editProfile.printerId)) {
      return editProfile.printerId;
    }
    const byName = savedPrinters.find((p) => p.name === editProfile.printer.name);
    return byName?.id ?? '';
  });

  const [addedMaterials, setAddedMaterials] = useState<FilamentSnapshot[]>(() =>
    editProfile ? profileMaterials(editProfile) : [],
  );
  const [pendingMaterialId, setPendingMaterialId] = useState<string>('');
  const [filamentMenuOpen, setFilamentMenuOpen] = useState<boolean>(false);
  const filamentDropdownRef = useRef<HTMLDivElement>(null);

  const [nozzleMm, setNozzleMm] = useState<number>(() =>
    editProfile ? effectiveNozzleMm(editProfile) : 0.4,
  );
  const [layerHeightMm, setLayerHeightMm] = useState<number>(() =>
    editProfile ? effectiveLayerHeightMm(editProfile) : 0.2,
  );
  const [showOverhangWarnings, setShowOverhangWarnings] = useState<boolean>(() =>
    editProfile ? editProfile.showOverhangWarnings !== false : true,
  );
  const [alwaysShowOverhangs, setAlwaysShowOverhangs] = useState<boolean>(() =>
    editProfile ? editProfile.alwaysShowOverhangs !== false : true,
  );
  const [applyColor, setApplyColor] = useState<boolean>(false);

  const prevPrinterIdsRef = useRef<string[]>(savedPrinters.map((p) => p.id));
  const prevMaterialIdsRef = useRef<string[]>(savedMaterials.map((m) => m.id));
  const dragCleanupRef = useRef<(() => void) | null>(null);

  // Cancel any active drag if the manager opens on top or the dialog unmounts.
  useEffect(() => {
    if (managerOpen && dragCleanupRef.current) {
      dragCleanupRef.current();
    }
  }, [managerOpen]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  // Auto-select newly added printer when user adds one from Print Profiles Manager while open.
  useEffect(() => {
    const prevIds = prevPrinterIdsRef.current;
    const added = savedPrinters.find((p) => !prevIds.includes(p.id));
    prevPrinterIdsRef.current = savedPrinters.map((p) => p.id);
    if (added) {
      setSelectedPrinterId(added.id);
      setNozzleMm(added.nozzleMm);
      setLayerHeightMm(added.layerHeightMm);
    } else if (selectedPrinterId && !savedPrinters.some((p) => p.id === selectedPrinterId)) {
      setSelectedPrinterId('');
    }
  }, [savedPrinters, selectedPrinterId]);

  // Auto-select newly added filament in the dropdown when user adds one in Print Profiles Manager.
  useEffect(() => {
    const prevIds = prevMaterialIdsRef.current;
    const added = savedMaterials.find((m) => !prevIds.includes(m.id));
    prevMaterialIdsRef.current = savedMaterials.map((m) => m.id);
    if (added) {
      setPendingMaterialId(added.id);
      setApplyColor(Boolean(added.autoApplyColor));
    } else if (pendingMaterialId && !savedMaterials.some((m) => m.id === pendingMaterialId)) {
      setPendingMaterialId('');
    }
  }, [savedMaterials, pendingMaterialId]);

  const selectedPrinter = savedPrinters.find((p) => p.id === selectedPrinterId) ?? null;
  const pendingMaterial = savedMaterials.find((m) => m.id === pendingMaterialId) ?? null;

  // Printers already attached to other profiles in this design (for clear labeling)
  const usedPrinterIds = useMemo(() => {
    const set = new Set<string>();
    for (const dp of docProfiles) {
      if (editProfile && dp.id === editProfile.id) continue;
      if (dp.printerId) set.add(dp.printerId);
      set.add(dp.printer.id);
    }
    return set;
  }, [docProfiles, editProfile]);

  // Only show saved filaments that are NOT already in `addedMaterials`
  const addedMaterialIds = useMemo(() => new Set(addedMaterials.map((m) => m.id)), [addedMaterials]);
  const availableMaterials = useMemo(
    () => savedMaterials.filter((m) => !addedMaterialIds.has(m.id)),
    [savedMaterials, addedMaterialIds],
  );

  // Close ONLY on Escape (and only when PrintProfilesPage is not open on top).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (usePrintProfileStore.getState().open) return;
        if (filamentMenuOpen) {
          e.preventDefault();
          e.stopPropagation();
          setFilamentMenuOpen(false);
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, filamentMenuOpen]);

  // Close the custom filament dropdown if clicking anywhere outside it inside the dialog.
  useEffect(() => {
    if (!filamentMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (filamentDropdownRef.current && !filamentDropdownRef.current.contains(e.target as Node)) {
        setFilamentMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [filamentMenuOpen]);

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, select, input, a')) return;
    e.preventDefault();
    dragCleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = pos;
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      window.removeEventListener('blur', cleanup);
      document.removeEventListener('pointerup', cleanup);
      if (dragCleanupRef.current === cleanup) dragCleanupRef.current = null;
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.buttons === 0) {
        cleanup();
        return;
      }
      setPos(clampPos(origin.x + (ev.clientX - startX), origin.y + (ev.clientY - startY)));
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
    window.addEventListener('blur', cleanup);
    document.addEventListener('pointerup', cleanup);
  };

  const handleAddPendingFilament = () => {
    if (!pendingMaterial) return;
    if (addedMaterialIds.has(pendingMaterial.id)) {
      setPendingMaterialId('');
      return;
    }
    setAddedMaterials((prev) => [...prev, toFilamentSnap(pendingMaterial)]);
    setApplyColor(Boolean(pendingMaterial.autoApplyColor));
    setPendingMaterialId('');
  };

  const handleRemoveFilament = (id: string) => {
    setAddedMaterials((prev) => prev.filter((m) => m.id !== id));
  };

  const handleOk = () => {
    const finalMaterials: FilamentSnapshot[] = [...addedMaterials];
    if (pendingMaterial && !addedMaterialIds.has(pendingMaterial.id)) {
      finalMaterials.push(toFilamentSnap(pendingMaterial));
    }

    if (!selectedPrinter) {
      onClose();
      return;
    }

    const fallbackPreset = FILAMENT_PRESETS.find((f) => f.presetId === 'generic-pla') ?? FILAMENT_PRESETS[0]!;
    const fallbackFilament = createFilamentFromPreset(fallbackPreset);
    const primaryMaterial: FilamentSnapshot = finalMaterials[0] ?? toFilamentSnap(fallbackFilament);
    const primarySaved = finalMaterials[0]
      ? savedMaterials.find((m) => m.id === primaryMaterial.id)
      : fallbackFilament;

    try {
      const profile = createDocumentPrintProfile(
        selectedPrinter,
        primarySaved ?? {
          ...primaryMaterial,
          updatedAt: new Date().toISOString(),
        },
        {
          nozzleMm,
          layerHeightMm,
        },
      );
      if (editProfile) {
        useDocumentStore.getState().dispatch({
          type: 'doc.updatePrintProfile',
          version: 1,
          params: {
            id: editProfile.id,
            printerId: profile.printerId,
            ...(finalMaterials.length > 0 ? { materialId: primaryMaterial.id } : {}),
            printer: profile.printer,
            material: primaryMaterial,
            materials: finalMaterials,
            nozzleMm,
            layerHeightMm,
            showOverhangWarnings,
            alwaysShowOverhangs,
          },
          meta: {
            source: 'ui',
            label: `Update Print Profile ${selectedPrinter.name}`,
          },
        });
      } else {
        const nextProfile: DocumentPrintProfile = {
          ...profile,
          ...(finalMaterials.length > 0 ? { materialId: primaryMaterial.id } : {}),
          material: primaryMaterial,
          ...(finalMaterials.length !== 1 ? { materials: finalMaterials } : {}),
          showOverhangWarnings,
          alwaysShowOverhangs,
        };
        useDocumentStore.getState().dispatch({
          type: 'doc.addPrintProfile',
          version: 1,
          params: {
            profile: nextProfile,
            ...(assignBodyIds && assignBodyIds.length > 0 ? { assignBodyIds } : {}),
            ...(applyColor && finalMaterials.length > 0 && primaryMaterial.color
              ? { applyColor: true }
              : { applyColor: false }),
          },
          meta: {
            source: 'ui',
            label: `Add Print Profile ${selectedPrinter.name}`,
          },
        });
      }
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : t('paf.ppQuick.saveError'), { kind: 'error' });
    }
  };

  const firstColor = addedMaterials[0]?.color ?? pendingMaterial?.color;

  const dialog = (
    <div
      role="dialog"
      aria-label={editProfile ? t('paf.ppQuick.editTitle') : t('paf.ppQuick.addTitle')}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left: pos.x,
        top: pos.y,
        width: DIALOG_WIDTH,
        maxWidth: 'calc(100vw - 16px)',
        maxHeight: 'calc(100vh - 16px)',
        zIndex: 180,
        pointerEvents: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: 13,
        borderRadius: 10,
        background: cssVar('surface-solid'),
        border: `1px solid ${cssVar('border-strong')}`,
        boxShadow: cssVar('shadow'),
        color: cssVar('text'),
        fontSize: 12,
        overflow: 'visible',
      }}
    >
      <style>{`
        .gcad-pp-qa-menu-scroll {
          scrollbar-width: thin;
          scrollbar-color: var(--gcad-border-strong) transparent;
        }
        .gcad-pp-qa-menu-scroll::-webkit-scrollbar { width: 7px; height: 7px; }
        .gcad-pp-qa-menu-scroll::-webkit-scrollbar-track { background: transparent; }
        .gcad-pp-qa-menu-scroll::-webkit-scrollbar-thumb {
          background: var(--gcad-border-strong);
          border-radius: 999px;
          border: 2px solid transparent;
          background-clip: padding-box;
        }
        .gcad-pp-qa-opt:hover { background: var(--gcad-hover-fill) !important; }
      `}</style>
      {/* Draggable header */}
      <div
        onPointerDown={startDrag}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          cursor: 'move',
          userSelect: 'none',
          paddingBottom: 6,
          borderBottom: `1px solid ${cssVar('border-muted')}`,
        }}
      >
        <span style={{ fontWeight: 700, fontSize: 13 }}>
          {editProfile
            ? t('paf.ppQuick.editTitle')
            : assignBodyIds && assignBodyIds.length > 0
              ? t('paf.ppQuick.addAssignTitle')
              : t('paf.ppQuick.addTitle')}
        </span>
        <button type="button" aria-label={t('common.close')} onClick={onClose} style={iconBtnStyle}>
          <X size={14} />
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
        {/* Printer selector */}
        <div style={fieldGroupStyle}>
          <label htmlFor="gcad-pp-qa-printer" style={sectionLabelStyle}>
            {t('paf.ppQuick.printer')}
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <select
              id="gcad-pp-qa-printer"
              value={selectedPrinterId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedPrinterId(nextId);
                const found = savedPrinters.find((p) => p.id === nextId);
                if (found) {
                  setNozzleMm(found.nozzleMm);
                  setLayerHeightMm(found.layerHeightMm);
                }
              }}
              style={selectStyle}
            >
              <option value="" style={optionStyle}>
                {t('paf.ppQuick.selectPrinter')}
              </option>
              {savedPrinters.map((p) => {
                const alreadyInDesign = usedPrinterIds.has(p.id);
                return (
                  <option key={p.id} value={p.id} style={optionStyle}>
                    {p.name} ({p.nozzleMm} mm){alreadyInDesign ? t('paf.ppQuick.inDesign') : ''}
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              title={t('paf.ppQuick.addPrinterTitle')}
              aria-label={t('paf.ppQuick.newPrinter')}
              onClick={() => usePrintProfileStore.getState().openPage('printers', { addPreset: true })}
              style={plusBtnStyle}
            >
              <Plus size={15} />
            </button>
          </div>
          {savedPrinters.length === 0 ? (
            <span style={helperTextStyle}>{t('paf.ppQuick.noSavedPrinters')}</span>
          ) : null}
        </div>

        {/* Multi-Filament selector */}
        <div style={fieldGroupStyle}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <label htmlFor="gcad-pp-qa-filament" style={sectionLabelStyle}>
              {t('paf.ppQuick.filaments')} {addedMaterials.length > 0 ? `(${addedMaterials.length})` : ''}
            </label>
          </div>

          {/* Already-added filaments on this printer */}
          {addedMaterials.length > 0 ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 2 }}>
              {addedMaterials.map((m) => (
                <span
                  key={m.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '3px 6px 3px 7px',
                    borderRadius: 6,
                    background: cssVar('section-bg'),
                    border: `1px solid ${cssVar('border')}`,
                    fontSize: 11.5,
                    color: cssVar('text'),
                    maxWidth: '100%',
                  }}
                >
                  <span style={swatchDotStyle(m.color ?? 'transparent', !m.color)} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {m.name}
                  </span>
                  <button
                    type="button"
                    aria-label={t('paf.ppQuick.removeItem', { name: m.name })}
                    title={t('paf.ppQuick.removeFilamentTitle')}
                    onClick={() => handleRemoveFilament(m.id)}
                    style={{
                      border: 'none',
                      background: 'transparent',
                      color: cssVar('text-muted'),
                      padding: 0,
                      display: 'inline-flex',
                      cursor: 'pointer',
                      flex: 'none',
                    }}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          {/* Custom Filament dropdown with real color swatches (no raw hex numbers) + Add + New */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div ref={filamentDropdownRef} style={{ position: 'relative', flex: 1, minWidth: 0 }}>
              <button
                type="button"
                id="gcad-pp-qa-filament"
                aria-haspopup="listbox"
                aria-expanded={filamentMenuOpen}
                disabled={availableMaterials.length === 0}
                onClick={() => setFilamentMenuOpen((v) => !v)}
                style={{
                  ...selectStyle,
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  textAlign: 'left',
                  opacity: availableMaterials.length === 0 ? 0.65 : 1,
                  cursor: availableMaterials.length === 0 ? 'default' : 'pointer',
                }}
              >
                {pendingMaterial ? (
                  <>
                    <span
                      style={{
                        ...swatchDotStyle(pendingMaterial.color ?? 'transparent', !pendingMaterial.color),
                        width: 12,
                        height: 12,
                      }}
                    />
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {pendingMaterial.name}
                    </span>
                  </>
                ) : (
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      color: cssVar('text-muted'),
                    }}
                  >
                    {availableMaterials.length > 0
                      ? addedMaterials.length > 0
                        ? t('paf.ppQuick.addAnotherFilament')
                        : t('paf.ppQuick.selectFilament')
                      : savedMaterials.length > 0
                        ? t('paf.ppQuick.allFilamentsAdded')
                        : t('paf.ppQuick.selectFilament')}
                  </span>
                )}
                <ChevronDown size={13} color={cssVar('text-muted')} style={{ flex: 'none' }} />
              </button>

              {filamentMenuOpen && availableMaterials.length > 0 ? (
                <div
                  role="listbox"
                  className="gcad-pp-qa-menu-scroll"
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: 'calc(100% + 4px)',
                    maxHeight: 200,
                    overflowY: 'auto',
                    zIndex: 20,
                    padding: 4,
                    borderRadius: 8,
                    background: cssVar('surface-solid'),
                    border: `1px solid ${cssVar('border-strong')}`,
                    boxShadow: cssVar('shadow'),
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  {availableMaterials.map((m) => {
                    const active = m.id === pendingMaterialId;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className="gcad-pp-qa-opt"
                        onClick={() => {
                          setPendingMaterialId(m.id);
                          setApplyColor(Boolean(m.autoApplyColor));
                          setFilamentMenuOpen(false);
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          width: '100%',
                          padding: '6px 8px',
                          borderRadius: 6,
                          border: 'none',
                          background: active ? cssVar('accent-soft') : 'transparent',
                          color: active ? cssVar('accent') : cssVar('text'),
                          fontSize: 12,
                          fontWeight: active ? 600 : 400,
                          textAlign: 'left',
                          cursor: 'pointer',
                        }}
                      >
                        <span
                          style={{
                            ...swatchDotStyle(m.color ?? 'transparent', !m.color),
                            width: 12,
                            height: 12,
                          }}
                        />
                        <span
                          style={{
                            flex: 1,
                            minWidth: 0,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {m.name}
                        </span>
                        <span style={{ fontSize: 10.5, color: cssVar('text-muted'), flex: 'none' }}>
                          {m.family}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              disabled={!pendingMaterial}
              onClick={handleAddPendingFilament}
              title={t('paf.ppQuick.addFilamentBtnTitle')}
              style={{
                ...secondaryBtnStyle,
                height: 32,
                padding: '0 10px',
                opacity: pendingMaterial ? 1 : 0.45,
                cursor: pendingMaterial ? 'pointer' : 'default',
                flex: 'none',
              }}
            >
              {t('paf.ppQuick.add')}
            </button>
            <button
              type="button"
              title={t('paf.ppQuick.newFilamentTitle')}
              aria-label={t('paf.ppQuick.newFilament')}
              onClick={() => {
                setFilamentMenuOpen(false);
                usePrintProfileStore.getState().openPage('materials', { addPreset: true });
              }}
              style={plusBtnStyle}
            >
              <Plus size={15} />
            </button>
          </div>
          {savedMaterials.length === 0 ? (
            <span style={helperTextStyle}>{t('paf.ppQuick.noSavedFilaments')}</span>
          ) : null}
        </div>

        {/* Quick Nozzle & Layer Height (when a saved FDM printer is selected) */}
        {selectedPrinter && selectedPrinter.type !== 'resin' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 2 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={sectionLabelStyle}>{t('paf.ppQuick.nozzle')}</span>
              <div style={{ display: 'inline-flex', gap: 3 }}>
                {COMMON_NOZZLE_SIZES_MM.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    aria-pressed={Math.abs(nozzleMm - sz) < 0.005}
                    onClick={() => {
                      setNozzleMm(sz);
                      if (layerHeightMm > sz * 0.8 || layerHeightMm < sz * 0.15) {
                        setLayerHeightMm(defaultLayerHeightForNozzle(sz));
                      }
                    }}
                    style={chipBtnStyle(Math.abs(nozzleMm - sz) < 0.005)}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={sectionLabelStyle}>{t('paf.ppQuick.layer')}</span>
              <div style={{ display: 'inline-flex', gap: 3 }}>
                {layerHeightsForNozzle(nozzleMm).slice(1, 5).map((lh) => (
                  <button
                    key={lh}
                    type="button"
                    aria-pressed={Math.abs(layerHeightMm - lh) < 0.005}
                    onClick={() => setLayerHeightMm(lh)}
                    style={chipBtnStyle(Math.abs(layerHeightMm - lh) < 0.005)}
                  >
                    {lh.toFixed(2)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {/* Per-design overhang warning settings */}
        {selectedPrinter ? (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 2 }}>
            <label
              title={t('paf.ppQuick.overhangWarnTitle')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 11.5,
                color: cssVar('text-muted'),
                cursor: 'pointer',
                userSelect: 'none',
              }}
            >
              <input
                type="checkbox"
                checked={showOverhangWarnings}
                onChange={(e) => setShowOverhangWarnings(e.target.checked)}
                style={{ margin: 0, cursor: 'pointer', accentColor: cssVar('accent') }}
              />
              <span>{t('paf.ppQuick.showOverhangWarnings')}</span>
            </label>
            <label
              title={t('paf.ppQuick.alwaysShowOverhangsTitle')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
                color: showOverhangWarnings ? cssVar('text-muted') : cssVar('text-faint'),
                opacity: showOverhangWarnings ? 1 : 0.55,
                cursor: showOverhangWarnings ? 'pointer' : 'not-allowed',
                userSelect: 'none',
              }}
            >
              <input
                type="checkbox"
                disabled={!showOverhangWarnings}
                checked={alwaysShowOverhangs}
                onChange={(e) => setAlwaysShowOverhangs(e.target.checked)}
                style={{ margin: 0, cursor: showOverhangWarnings ? 'pointer' : 'not-allowed', accentColor: cssVar('accent') }}
              />
              <span>{t('paf.ppQuick.alwaysShow')}</span>
            </label>
          </div>
        ) : null}

        {/* Optional filament color toggle when assigning to body */}
        {assignBodyIds && assignBodyIds.length > 0 && firstColor ? (
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11.5,
              color: cssVar('text-muted'),
              cursor: 'pointer',
              padding: '2px 0',
            }}
          >
            <input
              type="checkbox"
              checked={applyColor}
              onChange={(e) => setApplyColor(e.target.checked)}
              style={{ margin: 0, accentColor: cssVar('accent') }}
            />
            <span style={swatchDotStyle(firstColor, false)} />
            <span>{t('paf.ppQuick.applyColor')}</span>
          </label>
        ) : null}
      </div>

      {/* Footer */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingTop: 8,
          borderTop: `1px solid ${cssVar('border-muted')}`,
        }}
      >
        <button
          type="button"
          onClick={() => {
            dragCleanupRef.current?.();
            onClose();
            usePrintProfileStore.getState().openPage();
          }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            border: 'none',
            background: 'transparent',
            color: cssVar('text-muted'),
            fontSize: 11.5,
            cursor: 'pointer',
            padding: '4px 2px',
          }}
        >
          <SlidersHorizontal size={12} />
          <span>{t('paf.ppQuick.manage')}</span>
        </button>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <button type="button" onClick={onClose} style={secondaryBtnStyle}>
            {t('common.cancel')}
          </button>
          <button type="button" onClick={handleOk} style={primaryBtnStyle}>
            {t('common.ok')}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return dialog;
  return createPortal(dialog, document.body);
}

const fieldGroupStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
};

const sectionLabelStyle: CSSProperties = {
  fontSize: 10.5,
  fontWeight: 700,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: cssVar('text-muted'),
};

const selectStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: 32,
  padding: '0 8px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 12,
  outline: 'none',
  cursor: 'pointer',
};

const optionStyle: CSSProperties = {
  background: cssVar('surface-solid'),
  color: cssVar('text'),
};

const plusBtnStyle: CSSProperties = {
  width: 32,
  height: 32,
  flex: 'none',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  padding: 0,
};

const helperTextStyle: CSSProperties = {
  fontSize: 11,
  color: cssVar('text-muted'),
};

const secondaryBtnStyle: CSSProperties = {
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  borderRadius: 6,
  padding: '5px 12px',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
};

const primaryBtnStyle: CSSProperties = {
  border: `1px solid ${cssVar('accent')}`,
  background: cssVar('accent'),
  color: cssVar('accent-contrast'),
  borderRadius: 6,
  padding: '5px 16px',
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
};

function swatchDotStyle(color: string, empty: boolean): CSSProperties {
  return {
    width: 10,
    height: 10,
    borderRadius: '50%',
    background: empty ? 'transparent' : color,
    border: empty ? `1px dashed ${cssVar('border-strong')}` : '1px solid rgba(255,255,255,0.32)',
    flex: 'none',
  };
}

function chipBtnStyle(active: boolean): CSSProperties {
  return {
    border: `1px solid ${active ? cssVar('accent') : cssVar('border')}`,
    background: active ? cssVar('accent-soft') : 'transparent',
    color: active ? cssVar('accent') : cssVar('text-muted'),
    borderRadius: 4,
    padding: '2px 6px',
    fontSize: 10.5,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
  };
}

const iconBtnStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  cursor: 'pointer',
  padding: 2,
  borderRadius: 4,
  display: 'inline-flex',
  alignItems: 'center',
};
