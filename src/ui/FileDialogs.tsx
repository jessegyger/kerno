import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import type { KernelExportOptions } from '../kernel/adapter';
import { Box, Download, FileCode2, FolderUp, Layers, Package, PackagePlus, Printer, Search, X } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { t as i18nT, useT, type I18nKey } from '../i18n';
import {
  exportModelFormat,
  IMPORT_ACCEPT_ATTR,
  importAnyFile,
  sanitizeFileName,
} from '../core/io/fileActions';
import { useKernelStore } from '../kernel/client';
import { insertSavedDesignIntoWorkspace, useAssetStore } from '../session/assetStore';
import { useDesignStore } from '../session/designStore';
import { captureBodyThumbnails } from '../viewport/thumbnailCapture';
import { browserBodyRows } from './browserBodies';
import { registerPaletteAction } from './paletteActions';
import { useSettingsStore } from './settingsStore';
import { cssVar } from './theme';

type ExportCategory = 'mesh' | 'cad' | 'project';

interface ExportFormatSpec {
  id: string;
  ext: string;
  label: string;
  badgeKey?: I18nKey;
  badge?: string;
  category: ExportCategory;
  descriptionKey: I18nKey;
  needsSolid: boolean;
}

const EXPORT_FORMATS: ExportFormatSpec[] = [
  {
    id: 'stl',
    ext: 'stl',
    label: 'STL',
    badgeKey: 'ws.file.fmt.stlBadge',
    category: 'mesh',
    descriptionKey: 'ws.file.fmt.stlDesc',
    needsSolid: true,
  },
  {
    id: 'obj',
    ext: 'obj',
    label: 'OBJ',
    badgeKey: 'ws.file.fmt.objBadge',
    category: 'mesh',
    descriptionKey: 'ws.file.fmt.objDesc',
    needsSolid: true,
  },
  {
    id: 'glb',
    ext: 'glb',
    label: 'GLB',
    badgeKey: 'ws.file.fmt.glbBadge',
    category: 'mesh',
    descriptionKey: 'ws.file.fmt.glbDesc',
    needsSolid: true,
  },
  {
    id: 'gltf',
    ext: 'gltf',
    label: 'glTF',
    badgeKey: 'ws.file.fmt.gltfBadge',
    category: 'mesh',
    descriptionKey: 'ws.file.fmt.gltfDesc',
    needsSolid: true,
  },
  {
    id: 'step',
    ext: 'step',
    label: 'STEP',
    badge: 'AP214',
    category: 'cad',
    descriptionKey: 'ws.file.fmt.stepDesc',
    needsSolid: true,
  },
  {
    id: 'brep',
    ext: 'brep',
    label: 'BREP',
    badge: 'OCCT',
    category: 'cad',
    descriptionKey: 'ws.file.fmt.brepDesc',
    needsSolid: true,
  },
  {
    id: 'smb',
    ext: 'smb',
    label: 'SMB',
    badge: 'SMLib',
    category: 'cad',
    descriptionKey: 'ws.file.fmt.smbDesc',
    needsSolid: true,
  },
  {
    id: 'usda',
    ext: 'usda',
    label: 'USD',
    badge: 'USDA',
    category: 'cad',
    descriptionKey: 'ws.file.fmt.usdaDesc',
    needsSolid: true,
  },
  {
    id: 'dxf',
    ext: 'dxf',
    label: 'DXF',
    badge: '2D CAD',
    category: 'project',
    descriptionKey: 'ws.file.fmt.dxfDesc',
    needsSolid: true,
  },
  {
    id: 'svg',
    ext: 'svg',
    label: 'SVG',
    badgeKey: 'ws.file.fmt.svgBadge',
    category: 'project',
    descriptionKey: 'ws.file.fmt.svgDesc',
    needsSolid: true,
  },
  {
    id: 'gcad',
    ext: 'krno',
    label: 'Kerno',
    badgeKey: 'ws.file.fmt.gcadBadge',
    category: 'project',
    descriptionKey: 'ws.file.fmt.gcadDesc',
    needsSolid: false,
  },
];

type MeshQuality = 'fine' | 'standard' | 'draft';
const MESH_PRESETS: Record<MeshQuality, { labelKey: I18nKey; tolerance: number | null; angle: number }> = {
  fine: { labelKey: 'ws.file.meshFine', tolerance: 0.02, angle: 8 },
  standard: { labelKey: 'ws.file.meshStandard', tolerance: null, angle: 15 },
  draft: { labelKey: 'ws.file.meshDraft', tolerance: 0.2, angle: 25 },
};

export function InsertIntoDesignDialog({
  open,
  onClose,
  embedded = false,
}: {
  open: boolean;
  onClose: () => void;
  embedded?: boolean;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const designs = useDesignStore((s) => s.index.designs);
  const activeId = useDesignStore((s) => s.activeId);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setDragging(false);
    setBusyLabel(null);
  }, [open]);

  const filteredDesigns = useMemo(() => {
    const q = query.trim().toLowerCase();
    return designs.filter((d) => !q || d.name.toLowerCase().includes(q));
  }, [designs, query]);

  if (!open) return null;

  const insertFile = async (file: File) => {
    setBusyLabel(t('ws.file.insertingFile', { name: file.name }));
    setError(null);
    try {
      await useAssetStore.getState().importFileDirectlyToWorkspace(file);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  };

  const insertSaved = async (designId: string, name: string) => {
    setBusyLabel(t('ws.file.insertingFile', { name }));
    setError(null);
    try {
      await insertSavedDesignIntoWorkspace(designId, name);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyLabel(null);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && !busyLabel) void insertFile(file);
  };

  const content = (
    <div style={{ padding: embedded ? '4px 0 0' : '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
      <input
        ref={inputRef}
        type="file"
        accept={IMPORT_ACCEPT_ATTR}
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void insertFile(file);
        }}
      />

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => !busyLabel && inputRef.current?.click()}
        style={{
          padding: '20px 18px',
          borderRadius: 10,
          border: `1.5px dashed ${dragging ? cssVar('accent') : cssVar('border')}`,
          background: dragging ? cssVar('accent-soft') : cssVar('section-bg'),
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          cursor: busyLabel ? 'wait' : 'pointer',
          textAlign: 'center',
        }}
      >
        <PackagePlus size={22} color={dragging ? cssVar('accent') : cssVar('text-faint')} />
        <div style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>
          {busyLabel ?? t('ws.file.dropInsert')}
        </div>
        <div style={{ fontSize: 11.5, color: cssVar('text-muted') }}>
          {t('ws.file.insertExts')}
        </div>
      </div>

      {/* Saved Kerno Designs picker */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: cssVar('text') }}>
            {t('ws.file.insertFromMyDesigns', { count: filteredDesigns.length })}
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 8px',
              borderRadius: 7,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('input-bg'),
              minWidth: 160,
            }}
          >
            <Search size={12} color={cssVar('text-muted')} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('ws.file.filterDesignsPlaceholder')}
              style={{
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: cssVar('text'),
                fontSize: 11.5,
                width: '100%',
                fontFamily: 'inherit',
              }}
            />
          </div>
        </div>

        <div
          className="gcad-scroll"
          style={{
            maxHeight: 240,
            overflowY: 'auto',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))',
            gap: 8,
            paddingRight: 2,
          }}
        >
          {filteredDesigns.length === 0 ? (
            <div style={{ fontSize: 12, color: cssVar('text-muted'), padding: '12px 4px' }}>
              {t('ws.file.noMatchingSavedDesigns')}
            </div>
          ) : (
            filteredDesigns.map((d) => {
              const isCurrent = d.id === activeId;
              return (
                <button
                  key={d.id}
                  type="button"
                  disabled={Boolean(busyLabel)}
                  onClick={() => void insertSaved(d.id, d.name)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('section-bg'),
                    color: cssVar('text'),
                    textAlign: 'left',
                    cursor: busyLabel ? 'wait' : 'pointer',
                    fontFamily: 'inherit',
                  }}
                >
                  <Box size={15} color={cssVar('accent')} style={{ flexShrink: 0 }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {d.name}
                    </div>
                    <div style={{ fontSize: 10.5, color: cssVar('text-muted') }}>
                      {isCurrent ? t('ws.file.currentDesignCopy') : t('ws.file.insertIntoWorkspace')}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {error && <div style={errorBoxStyle}>{error}</div>}
    </div>
  );

  if (embedded) return content;

  return (
    <div style={backdropStyle} onMouseDown={(e) => e.target === e.currentTarget && !busyLabel && onClose()}>
      <div style={modalStyle}>{content}</div>
    </div>
  );
}

registerPaletteAction({
  id: 'export',
  label: 'Export…',
  section: 'File',
  keywords: ['export', 'step', 'stl', '3mf', 'obj', 'gltf', 'glb', 'iges', 'brep', 'dxf', 'svg', 'body', 'part', 'download'],
  icon: <Download size={14} />,
  run: () => {
    useSettingsStore.getState().openSettings('import-export', 'export', null);
  },
});

export function ExportDialog({
  open,
  onClose,
  embedded = false,
}: {
  open: boolean;
  onClose: () => void;
  /** When true, render panel content only (no modal chrome). Used by Settings. */
  embedded?: boolean;
}) {
  const t = useT();
  const docName = useDocumentStore((s) => s.document.name);
  const bodies = useDocumentStore((s) => s.document.bodies);
  const solids = useKernelStore((s) => s.solids);
  const kernelGeneration = useKernelStore((s) => s.generation);
  const hasSolids = solids.length > 0;
  const exportBodyId = useSettingsStore((s) => s.exportBodyId);
  const bodyRows = useMemo(
    () => browserBodyRows(bodies, solids, kernelGeneration),
    [bodies, solids, kernelGeneration],
  );

  const [formatId, setFormatId] = useState<string>('stl');
  const [fileStem, setFileStem] = useState<string>(() => sanitizeFileName(docName));
  const [fileStemEdited, setFileStemEdited] = useState(false);
  const [selectedBodyIds, setSelectedBodyIds] = useState<string[]>([]);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [stlAscii, setStlAscii] = useState(false);
  const [meshQuality, setMeshQuality] = useState<MeshQuality>('standard');
  const [gltfEdges, setGltfEdges] = useState(true);
  const [stepUnit, setStepUnit] = useState<'mm' | 'cm' | 'm' | 'inch'>('mm');
  const [stepAssembly, setStepAssembly] = useState(false);
  const [smbAscii, setSmbAscii] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setFileStemEdited(false);

    const visibleRows = bodyRows.filter((b) => b.visible);
    let initialIds: string[];
    let initialStem = sanitizeFileName(docName);

    if (exportBodyId && bodyRows.some((b) => b.id === exportBodyId)) {
      initialIds = [exportBodyId];
      const match = bodyRows.find((b) => b.id === exportBodyId);
      if (match) initialStem = sanitizeFileName(match.name);
    } else if (visibleRows.length === 1) {
      initialIds = [visibleRows[0].id];
      initialStem = sanitizeFileName(visibleRows[0].name);
    } else if (bodyRows.length === 1) {
      initialIds = [bodyRows[0].id];
      initialStem = sanitizeFileName(bodyRows[0].name);
    } else {
      initialIds = (visibleRows.length > 0 ? visibleRows : bodyRows).map((b) => b.id);
    }

    setSelectedBodyIds(initialIds);
    setFileStem(initialStem);

    let cancelled = false;
    if (bodyRows.length > 0) {
      void captureBodyThumbnails()
        .then((thumbs) => {
          if (!cancelled) setThumbnails(thumbs);
        })
        .catch(() => {
          if (!cancelled) setThumbnails({});
        });
    } else {
      setThumbnails({});
    }
    return () => {
      cancelled = true;
    };
  }, [open, docName, exportBodyId, bodyRows]);

  useEffect(() => {
    if (!open || embedded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, busy, onClose, embedded]);

  if (!open) return null;

  const spec = EXPORT_FORMATS.find((f) => f.id === formatId) ?? EXPORT_FORMATS[0];
  const needsBodySelection = spec.needsSolid && bodyRows.length > 0;
  const disabled = busy || (spec.needsSolid && (!hasSolids || (needsBodySelection && selectedBodyIds.length === 0)));

  const selectBodies = (nextIds: string[]) => {
    setSelectedBodyIds(nextIds);
    if (!fileStemEdited) {
      if (nextIds.length === 1) {
        const match = bodyRows.find((b) => b.id === nextIds[0]);
        setFileStem(match ? sanitizeFileName(match.name) : sanitizeFileName(docName));
      } else {
        setFileStem(sanitizeFileName(docName));
      }
    }
  };

  const toggleBodySelection = (id: string, multi: boolean) => {
    if (!multi) {
      selectBodies([id]);
      return;
    }
    const exists = selectedBodyIds.includes(id);
    const next = exists
      ? selectedBodyIds.filter((x) => x !== id)
      : [...selectedBodyIds, id];
    selectBodies(next);
  };

  const buildOptions = (): KernelExportOptions | undefined => {
    const preset = MESH_PRESETS[meshQuality];
    if (spec.id === 'stl') {
      return {
        ascii: stlAscii,
        tolerance: preset.tolerance,
        angle: preset.angle,
      };
    }
    if (spec.id === 'obj') {
      return {
        tolerance: preset.tolerance,
        angle: preset.angle,
      };
    }
    if (spec.id === 'glb' || spec.id === 'gltf') {
      return {
        tolerance: preset.tolerance,
        angle: preset.angle,
        edges: gltfEdges,
      };
    }
    if (spec.id === 'step') {
      return {
        unit: stepUnit,
        name: fileStem.trim() || 'part',
        assembly: stepAssembly,
      };
    }
    if (spec.id === 'smb') {
      return { ascii: smbAscii };
    }
    return undefined;
  };

  const handleExport = async () => {
    if (disabled) return;
    setBusy(true);
    setError(null);
    try {
      const stem = sanitizeFileName(fileStem, 'part').replace(/\.[^.]+$/, '') || 'part';
      const bodyIdsArg =
        spec.needsSolid && selectedBodyIds.length > 0 && selectedBodyIds.length < bodyRows.length
          ? selectedBodyIds
          : undefined;
      await exportModelFormat(`${stem}.${spec.ext}`, buildOptions(), bodyIdsArg);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const content = (
    <>
        {!embedded && (
        <div style={headerStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={headerIconWrap}>
              <Download size={16} />
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: cssVar('text') }}>{t('ws.file.exportModelTitle')}</div>
              <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
                {t('ws.file.exportModelSub')}
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label={t('ws.file.closeExportAria')}
            onClick={() => !busy && onClose()}
            style={closeBtnStyle}
          >
            <X size={16} />
          </button>
        </div>
        )}

        <div style={{ padding: embedded ? '4px 0 0' : '16px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Bodies Picker */}
          {bodyRows.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={labelStyle}>
                  {t('ws.file.bodiesCount', { selected: selectedBodyIds.length, total: bodyRows.length })}
                </span>
                {bodyRows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const allSelected = selectedBodyIds.length === bodyRows.length;
                      selectBodies(allSelected ? [] : bodyRows.map((b) => b.id));
                    }}
                    style={{
                      background: 'transparent',
                      border: `1px solid ${cssVar('border')}`,
                      borderRadius: 5,
                      padding: '3px 8px',
                      fontSize: 11,
                      color: cssVar('text-muted'),
                      cursor: 'pointer',
                    }}
                  >
                    {selectedBodyIds.length === bodyRows.length ? t('ws.file.clearAll') : t('ws.file.allBodies')}
                  </button>
                )}
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))',
                  gap: 8,
                }}
              >
                {bodyRows.map((row) => {
                  const selected = selectedBodyIds.includes(row.id);
                  const thumb = thumbnails[row.id];
                  return (
                    <button
                      key={row.id}
                      type="button"
                      onClick={(e) => toggleBodySelection(row.id, e.ctrlKey || e.metaKey || e.shiftKey)}
                      title={t('ws.file.bodySelectTitle', { name: row.name })}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        padding: 6,
                        borderRadius: 8,
                        border: `1px solid ${selected ? cssVar('accent') : cssVar('border')}`,
                        background: selected ? cssVar('accent-soft') : cssVar('section-bg'),
                        cursor: 'pointer',
                        textAlign: 'left',
                        opacity: row.visible ? 1 : 0.65,
                      }}
                    >
                      <div
                        style={{
                          width: '100%',
                          aspectRatio: '4 / 3',
                          borderRadius: 5,
                          overflow: 'hidden',
                          background: cssVar('bg'),
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: cssVar('text-muted'),
                        }}
                      >
                        {thumb ? (
                          <img
                            src={thumb}
                            alt={row.name}
                            style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                          />
                        ) : (
                          <Box size={22} />
                        )}
                      </div>
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: selected ? 600 : 500,
                          color: selected ? cssVar('text') : cssVar('text-muted'),
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          width: '100%',
                        }}
                      >
                        {row.name}
                      </div>
                    </button>
                  );
                })}
              </div>
              {bodyRows.length > 1 && (
                <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
                  {t('ws.file.bodySelectHint')}
                </div>
              )}
            </div>
          )}

          {/* File Name */}
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={labelStyle}>{t('ws.file.fileName')}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 0 }}>
              <input
                type="text"
                value={fileStem}
                onChange={(e) => {
                  setFileStemEdited(true);
                  setFileStem(e.target.value);
                }}
                placeholder="part"
                style={{
                  ...inputStyle,
                  borderTopRightRadius: 0,
                  borderBottomRightRadius: 0,
                  flex: 1,
                }}
              />
              <span
                style={{
                  height: 36,
                  display: 'inline-flex',
                  alignItems: 'center',
                  padding: '0 12px',
                  background: cssVar('section-bg'),
                  border: `1px solid ${cssVar('border')}`,
                  borderLeft: 'none',
                  borderTopRightRadius: 7,
                  borderBottomRightRadius: 7,
                  color: cssVar('accent'),
                  fontSize: 13,
                  fontFamily: 'ui-monospace, monospace',
                }}
              >
                .{spec.ext}
              </span>
            </div>
          </label>

          {/* Format Sections */}
          <FormatSection
            title={t('ws.file.catMesh')}
            icon={<Printer size={13} />}
            formats={EXPORT_FORMATS.filter((f) => f.category === 'mesh')}
            selectedId={formatId}
            onSelect={setFormatId}
          />
          <FormatSection
            title={t('ws.file.catCad')}
            icon={<Package size={13} />}
            formats={EXPORT_FORMATS.filter((f) => f.category === 'cad')}
            selectedId={formatId}
            onSelect={setFormatId}
          />
          <FormatSection
            title={t('ws.file.catProject')}
            icon={<Layers size={13} />}
            formats={EXPORT_FORMATS.filter((f) => f.category === 'project')}
            selectedId={formatId}
            onSelect={setFormatId}
          />

          {/* Format Details & Options */}
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 9,
              background: cssVar('section-bg'),
              border: `1px solid ${cssVar('border-muted')}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ fontSize: 12.5, color: cssVar('text') }}>{t(spec.descriptionKey)}</div>

            {(spec.id === 'stl' || spec.id === 'obj' || spec.id === 'glb' || spec.id === 'gltf') && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
                <label style={inlineFieldStyle}>
                  <span style={subLabelStyle}>{t('ws.file.meshQuality')}</span>
                  <select
                    value={meshQuality}
                    onChange={(e) => setMeshQuality(e.target.value as MeshQuality)}
                    style={selectStyle}
                  >
                    {(Object.keys(MESH_PRESETS) as MeshQuality[]).map((key) => (
                      <option key={key} value={key} style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>
                        {t(MESH_PRESETS[key].labelKey)}
                      </option>
                    ))}
                  </select>
                </label>

                {spec.id === 'stl' && (
                  <label style={checkboxLabelStyle}>
                    <input
                      type="checkbox"
                      checked={stlAscii}
                      onChange={(e) => setStlAscii(e.target.checked)}
                      style={{ accentColor: cssVar('accent') }}
                    />
                    <span>{t('ws.file.stlAscii')}</span>
                  </label>
                )}

                {(spec.id === 'glb' || spec.id === 'gltf') && (
                  <label style={checkboxLabelStyle}>
                    <input
                      type="checkbox"
                      checked={gltfEdges}
                      onChange={(e) => setGltfEdges(e.target.checked)}
                      style={{ accentColor: cssVar('accent') }}
                    />
                    <span>{t('ws.file.includeBrepEdges')}</span>
                  </label>
                )}
              </div>
            )}

            {spec.id === 'step' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14 }}>
                <label style={inlineFieldStyle}>
                  <span style={subLabelStyle}>{t('ws.file.units')}</span>
                  <select
                    value={stepUnit}
                    onChange={(e) => setStepUnit(e.target.value as 'mm' | 'cm' | 'm' | 'inch')}
                    style={selectStyle}
                  >
                    <option value="mm" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>{t('ws.file.unitMm')}</option>
                    <option value="cm" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>{t('ws.file.unitCm')}</option>
                    <option value="m" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>{t('ws.file.unitM')}</option>
                    <option value="inch" style={{ background: cssVar('surface-solid'), color: cssVar('text') }}>{t('ws.file.unitIn')}</option>
                  </select>
                </label>
                <label style={checkboxLabelStyle}>
                  <input
                    type="checkbox"
                    checked={stepAssembly}
                    onChange={(e) => setStepAssembly(e.target.checked)}
                    style={{ accentColor: cssVar('accent') }}
                  />
                  <span>{t('ws.file.stepAssembly')}</span>
                </label>
              </div>
            )}

            {spec.id === 'smb' && (
              <label style={checkboxLabelStyle}>
                <input
                  type="checkbox"
                  checked={smbAscii}
                  onChange={(e) => setSmbAscii(e.target.checked)}
                  style={{ accentColor: cssVar('accent') }}
                />
                <span>{t('ws.file.smbAscii')}</span>
              </label>
            )}
          </div>

          {spec.needsSolid && !hasSolids && (
            <div style={warnBoxStyle}>
              {t('ws.file.needSolidWarn', { ext: spec.ext })}
            </div>
          )}

          {error && <div style={errorBoxStyle}>{error}</div>}
        </div>

        <div style={embedded ? embeddedFooterStyle : footerStyle}>
          {!embedded && (
            <button type="button" onClick={() => !busy && onClose()} style={secondaryBtnStyle}>
              {t('common.cancel')}
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => void handleExport()}
            style={primaryBtnStyle(disabled)}
          >
            <Download size={14} />
            <span>{busy ? t('ws.file.exporting') : t('ws.file.exportExt', { ext: spec.ext })}</span>
          </button>
        </div>
    </>
  );

  if (embedded) {
    return <div aria-label={t('ws.file.exportModelAria')}>{content}</div>;
  }

  return (
    <div style={backdropStyle} onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t('ws.file.exportModelAria')} className="gcad-scroll" style={modalStyle}>
        {content}
      </div>
    </div>
  );
}

function FormatSection({
  title,
  icon,
  formats,
  selectedId,
  onSelect,
}: {
  title: string;
  icon: React.ReactNode;
  formats: ExportFormatSpec[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, ...labelStyle }}>
        {icon}
        <span>{title}</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(72px, 1fr))', gap: 7 }}>
        {formats.map((f) => {
          const active = f.id === selectedId;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => onSelect(f.id)}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-start',
                gap: 2,
                padding: '8px 10px',
                borderRadius: 8,
                cursor: 'pointer',
                textAlign: 'left',
                border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
                background: active ? cssVar('accent-soft') : cssVar('section-bg'),
                color: active ? cssVar('accent') : cssVar('text'),
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 600 }}>{f.label}</span>
              <span style={{ fontSize: 10.5, color: active ? cssVar('accent') : cssVar('text-muted') }}>
                {f.badgeKey ? i18nT(f.badgeKey) : f.badge}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ImportDialog({
  open,
  onClose,
  embedded = false,
}: {
  open: boolean;
  onClose: () => void;
  embedded?: boolean;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setDragging(false);
  }, [open]);

  useEffect(() => {
    if (!open || embedded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, busy, onClose, embedded]);

  if (!open) return null;

  const processFile = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      await importAnyFile(file);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && !busy) void processFile(file);
  };

  const content = (
    <>
        {!embedded && (
        <div style={headerStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div style={headerIconWrap}>
              <FolderUp size={16} />
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: cssVar('text') }}>{t('ws.file.importTitle')}</div>
              <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
                {t('ws.file.importSub')}
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label={t('ws.file.closeImportAria')}
            onClick={() => !busy && onClose()}
            style={closeBtnStyle}
          >
            <X size={16} />
          </button>
        </div>
        )}

        <div style={{ padding: embedded ? '4px 0 0' : '16px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <input
            ref={inputRef}
            type="file"
            accept={IMPORT_ACCEPT_ATTR}
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void processFile(file);
            }}
          />

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => !busy && inputRef.current?.click()}
            style={{
              padding: '28px 20px',
              borderRadius: 10,
              border: `1.5px dashed ${dragging ? cssVar('accent') : cssVar('border')}`,
              background: dragging ? cssVar('accent-soft') : cssVar('section-bg'),
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              cursor: busy ? 'wait' : 'pointer',
              textAlign: 'center',
            }}
          >
            <FolderUp size={26} color={dragging ? cssVar('accent') : cssVar('text-faint')} />
            <div style={{ fontSize: 13.5, fontWeight: 600, color: cssVar('text') }}>
              {busy ? t('ws.file.importingFile') : t('ws.file.dropBrowse')}
            </div>
            <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
              {t('ws.file.importExts')}
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
              gap: 10,
            }}
          >
            <div style={infoCardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: cssVar('accent') }}>
                <Layers size={13} />
                <span>{t('ws.file.vectorsImages')}</span>
              </div>
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                <code>.svg</code>, <code>.png</code>, <code>.jpg</code>, <code>.webp</code> {t('ws.file.vectorsDesc')}
              </div>
            </div>
            <div style={infoCardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: cssVar('accent') }}>
                <Package size={13} />
                <span>{t('ws.file.cadMeshes')}</span>
              </div>
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                <code>.step</code>, <code>.stp</code>, <code>.igs</code>, <code>.brep</code>,{' '}
                <code>.smb</code>, <code>.usd</code>, <code>.stl</code>, <code>.obj</code>,{' '}
                <code>.3mf</code> {t('ws.file.cadMeshesNote')}
              </div>
            </div>
            <div style={infoCardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: cssVar('accent') }}>
                <FileCode2 size={13} />
                <span>{t('ws.file.nativeProject')}</span>
              </div>
              <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45 }}>
                <code>.krno</code>, <code>.gcad</code>, <code>.json</code> {t('ws.file.nativeProjectDesc')}
              </div>
            </div>
          </div>

          {error && <div style={errorBoxStyle}>{error}</div>}
        </div>

        <div style={embedded ? embeddedFooterStyle : footerStyle}>
          {!embedded && (
            <button type="button" onClick={() => !busy && onClose()} style={secondaryBtnStyle}>
              {t('common.cancel')}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            style={primaryBtnStyle(busy)}
          >
            <FolderUp size={14} />
            <span>{t('ws.file.browseFiles')}</span>
          </button>
        </div>
    </>
  );

  if (embedded) {
    return <div aria-label={t('ws.file.importFileAria')}>{content}</div>;
  }

  return (
    <div style={backdropStyle} onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={t('ws.file.importFileAria')} className="gcad-scroll" style={{ ...modalStyle, maxWidth: 480 }}>
        {content}
      </div>
    </div>
  );
}

const backdropStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 208,
  background: cssVar('overlay'),
  backdropFilter: 'blur(6px)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
};

const modalStyle: CSSProperties = {
  width: '100%',
  maxWidth: 560,
  maxHeight: '90vh',
  overflowY: 'auto',
  borderRadius: 14,
  background: cssVar('surface'),
  border: `1px solid ${cssVar('border')}`,
  boxShadow: cssVar('shadow'),
  color: cssVar('text'),
  display: 'flex',
  flexDirection: 'column',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '15px 20px',
  borderBottom: `1px solid ${cssVar('border-muted')}`,
};

const headerIconWrap: CSSProperties = {
  width: 32,
  height: 32,
  borderRadius: 8,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: cssVar('accent-soft'),
  border: `1px solid ${cssVar('accent-border')}`,
  color: cssVar('accent'),
};

const closeBtnStyle: CSSProperties = {
  width: 30,
  height: 30,
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-faint'),
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

const labelStyle: CSSProperties = {
  fontSize: 11.5,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: cssVar('text-muted'),
};

const subLabelStyle: CSSProperties = {
  fontSize: 12,
  color: cssVar('text-faint'),
};

const inputStyle: CSSProperties = {
  height: 36,
  padding: '0 11px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 13,
  outline: 'none',
};

const selectStyle: CSSProperties = {
  height: 30,
  padding: '0 8px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 12,
};

const inlineFieldStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
};

const checkboxLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 7,
  fontSize: 12.5,
  color: cssVar('text'),
  cursor: 'pointer',
};

const infoCardStyle: CSSProperties = {
  padding: '10px 12px',
  borderRadius: 8,
  background: cssVar('section-bg'),
  border: '1px solid rgba(255,255,255,0.08)',
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
};

const warnBoxStyle: CSSProperties = {
  padding: '9px 12px',
  borderRadius: 8,
  background: cssVar('accent-soft'),
  border: `1px solid ${cssVar('accent-border')}`,
  color: cssVar('accent'),
  fontSize: 12,
};

const errorBoxStyle: CSSProperties = {
  padding: '9px 12px',
  borderRadius: 8,
  background: cssVar('danger-soft'),
  border: `1px solid ${cssVar('danger-border')}`,
  color: cssVar('danger'),
  fontSize: 12,
};

const footerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 10,
  padding: '13px 20px',
  borderTop: `1px solid ${cssVar('border-muted')}`,
};

const embeddedFooterStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 10,
  padding: '14px 0 0',
  borderTop: `1px solid ${cssVar('border-muted')}`,
  marginTop: 4,
};

const secondaryBtnStyle: CSSProperties = {
  height: 36,
  padding: '0 14px',
  borderRadius: 8,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text'),
  fontSize: 13,
  fontWeight: 500,
  cursor: 'pointer',
};

function primaryBtnStyle(disabled: boolean): CSSProperties {
  return {
    height: 36,
    padding: '0 16px',
    borderRadius: 8,
    border: `1px solid ${disabled ? cssVar('border') : cssVar('accent-border-strong')}`,
    background: disabled ? cssVar('section-bg') : cssVar('accent-soft'),
    color: disabled ? cssVar('text-disabled') : cssVar('accent'),
    fontSize: 13,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 7,
    cursor: disabled ? 'not-allowed' : 'pointer',
  };
}
