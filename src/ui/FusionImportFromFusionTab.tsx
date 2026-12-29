import React, { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  ExternalLink,
  Plug,
  RefreshCw,
  Search,
  Settings,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  LIBRARY_FORMAT_META,
  type LibraryDesignEntry,
  type LibraryExportFormat,
} from '../fusion/bridge';
import { useFusionLibraryStore } from '../fusion/fusionLibraryStore';
import { CURRENT_DUMP_VERSION, isDumpOutdated } from '../fusion/fusionLibraryStorage';
import { useT } from '../i18n';
import { formatBytes } from '../cloud/plans';
import { cssVar } from './theme';

const PRIMARY_FORMATS: LibraryExportFormat[] = ['step', 'f3d'];
const EXTRA_FORMATS: LibraryExportFormat[] = ['stl', 'iges', 'sat', 'smt'];

interface Props {
  onOpenSettings: () => void;
  onOpenInLibrary: (key: string) => void;
}

export const FusionImportFromFusionTab: React.FC<Props> = ({ onOpenSettings, onOpenInLibrary }) => {
  const t = useT();
  const {
    connected,
    connecting,
    library,
    job,
    exportItems,
    errorMessage,
    selectedKeys,
    hiddenFromScanKeys,
    formats,
    walkTimeline,
    overwrite,
    connect,
    scanAllDesigns,
    exportKeys,
    removeFromScanList,
    openInFusionApp,
    cancelActiveJob,
    toggleSelectKey,
    selectKeys,
    clearSelection,
    toggleFormat,
    setWalkTimeline,
    setOverwrite,
  } = useFusionLibraryStore();

  const [query, setQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'missing' | 'outdated' | 'exported'>('all');
  const [showMoreFormats, setShowMoreFormats] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    entry: LibraryDesignEntry;
  } | null>(null);
  const lastAnchorKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
    };
  }, [contextMenu]);

  const [nowTick, setNowTick] = useState(() => Date.now());
  const isJobRunning = Boolean(job && (job.state === 'queued' || job.state === 'running'));
  useEffect(() => {
    if (!isJobRunning) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isJobRunning]);
  const hiddenSet = useMemo(() => new Set(hiddenFromScanKeys), [hiddenFromScanKeys]);
  const allEntries = useMemo(
    () => Object.values(library.designs).filter((d) => !hiddenSet.has(d.key)),
    [library.designs, hiddenSet],
  );

  const projects = useMemo(() => {
    const set = new Set<string>();
    for (const d of allEntries) if (d.project) set.add(d.project);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [allEntries]);

  const counts = useMemo(() => {
    let exported = 0;
    let outdated = 0;
    let missing = 0;
    let openCount = 0;
    for (const d of allEntries) {
      if (d.hasStep || d.hasDump || d.hasManifest) exported += 1;
      else missing += 1;
      if (d.needsUpdate || isDumpOutdated(d)) outdated += 1;
      if (d.isOpen) openCount += 1;
    }
    return { total: allEntries.length, exported, outdated, missing, openCount };
  }, [allEntries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allEntries
      .filter((d) => {
        if (projectFilter && d.project !== projectFilter) return false;
        const isExported = Boolean(d.hasStep || d.hasDump || d.hasManifest);
        if (statusFilter === 'open' && !d.isOpen) return false;
        if (statusFilter === 'missing' && isExported) return false;
        if (statusFilter === 'exported' && !isExported) return false;
        if (statusFilter === 'outdated' && !(d.needsUpdate || isDumpOutdated(d))) return false;
        if (q) {
          const hay = `${d.name} ${d.project ?? ''} ${d.folderPath ?? d.folder ?? ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          Number(Boolean(b.isOpen)) - Number(Boolean(a.isOpen)) ||
          (b.updated || '').localeCompare(a.updated || '') ||
          a.name.localeCompare(b.name),
      );
  }, [allEntries, query, projectFilter, statusFilter]);

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const extraFormatCount = formats.filter((f) => EXTRA_FORMATS.includes(f)).length;

  const handleRowToggle = (key: string, shiftKey: boolean) => {
    if (shiftKey && lastAnchorKeyRef.current) {
      const a = filtered.findIndex((d) => d.key === lastAnchorKeyRef.current);
      const b = filtered.findIndex((d) => d.key === key);
      if (a >= 0 && b >= 0) {
        const [start, end] = a <= b ? [a, b] : [b, a];
        const rangeKeys = filtered.slice(start, end + 1).map((d) => d.key);
        const merged = Array.from(new Set([...selectedKeys, ...rangeKeys]));
        selectKeys(merged);
        lastAnchorKeyRef.current = key;
        return;
      }
    }
    toggleSelectKey(key);
    lastAnchorKeyRef.current = key;
  };

  const selectMissing = () => {
    selectKeys(filtered.filter((d) => !d.hasStep || !d.hasDump).map((d) => d.key));
  };

  const selectOutdated = () => {
    selectKeys(filtered.filter((d) => d.needsUpdate || isDumpOutdated(d)).map((d) => d.key));
  };

  const selectedExportedCount = useMemo(
    () =>
      selectedKeys.filter((k) => {
        const d = library.designs[k];
        return Boolean(d && (d.hasStep || d.hasDump || d.hasManifest));
      }).length,
    [selectedKeys, library.designs],
  );

  const startImport = () => {
    const isExplicitSelection = selectedKeys.length > 0;
    const keys = isExplicitSelection ? selectedKeys : filtered.map((d) => d.key);
    if (keys.length === 0) return;
    // If you explicitly selected already-imported design(s), update them cleanly without hunting for a hidden checkbox.
    const shouldOverwrite = overwrite || (isExplicitSelection && selectedExportedCount > 0);
    void exportKeys(keys, {
      formats,
      walkTimeline,
      overwrite: shouldOverwrite,
    });
  };

  const showExportItems = Boolean(
    job?.kind === 'export' &&
      exportItems.length > 0 &&
      (isJobRunning || exportItems.some((it) => it.state === 'done' || it.state === 'failed')),
  );
  const doneItemCount = exportItems.filter((it) => it.state === 'done').length;
  const pct =
    job?.kind === 'export' && exportItems.length > 0
      ? Math.min(
          100,
          Math.round(
            exportItems.reduce((sum, it) => sum + (it.state === 'done' || it.state === 'failed' ? 100 : it.percent), 0) /
              exportItems.length,
          ),
        )
      : job && job.total > 0
        ? Math.min(100, Math.round((job.step / job.total) * 100))
        : 0;

  const formatElapsed = (startedAt?: number, finishedAt?: number): string => {
    if (!startedAt) return '';
    const end = finishedAt ?? nowTick;
    const sec = Math.max(0, Math.floor((end - startedAt) / 1000));
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}m ${s.toString().padStart(2, '0')}s`;
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      {/* Row 1: Compact Action Bar (Scan + Count on left, Include + Import button on right) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexWrap: 'wrap',
          padding: '10px 16px',
          borderBottom: `1px solid ${cssVar('border')}`,
          background: cssVar('section-bg'),
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {!connected ? (
            <>
              <button
                type="button"
                onClick={() => void connect()}
                disabled={connecting}
                style={primaryBtnStyle}
              >
                <Plug size={14} />
                {connecting ? t('paf.fusionSettings.connecting') : t('paf.fusionImportTab.connectFusion')}
              </button>
              <button type="button" onClick={onOpenSettings} style={secondaryBtnStyle}>
                <Settings size={13} />
                {t('paf.fusionImportTab.setup')}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void scanAllDesigns()}
              disabled={isJobRunning}
              style={secondaryBtnStyle}
            >
              <RefreshCw size={13} />
              {t('paf.fusionImportTab.scanFusion')}
            </button>
          )}

          <span style={{ fontSize: 12, color: cssVar('text-muted') }}>
            <strong style={{ color: cssVar('text') }}>{counts.total}</strong>
            {t('paf.fusionImportTab.found')}
            {counts.exported > 0 ? (
              <>
                {' · '}
                <strong style={{ color: '#22c55e' }}>{counts.exported}</strong>
                {t('paf.fusionImportTab.inLibraryLower')}
              </>
            ) : null}
            {counts.outdated > 0 ? (
              <>
                {' · '}
                <strong style={{ color: cssVar('palette-construction') }}>{counts.outdated}</strong>
                {t('paf.fusionImportTab.updatedLower')}
              </>
            ) : null}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {PRIMARY_FORMATS.map((fmt) => {
            const on = formats.includes(fmt);
            return (
              <button key={fmt} type="button" onClick={() => toggleFormat(fmt)} style={pillStyle(on)}>
                {on && <Check size={11} />}
                {LIBRARY_FORMAT_META[fmt].label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setWalkTimeline(!walkTimeline)}
            style={pillStyle(walkTimeline)}
            title={t('paf.fusionImportTab.fullDumpTitle')}
          >
            {walkTimeline && <Check size={11} />}
            {t('paf.fusionImportTab.fullDump')}
          </button>

          {/* Optional extra formats tucked away */}
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              onClick={() => setShowMoreFormats((v) => !v)}
              style={pillStyle(showMoreFormats || extraFormatCount > 0)}
              title={t('paf.fusionImportTab.moreFormatsTitle')}
            >
              {t('paf.fusionImportTab.more')}
              {extraFormatCount > 0 ? ` (${extraFormatCount})` : ''}
              <ChevronDown size={11} />
            </button>
            {showMoreFormats && (
              <div
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 'calc(100% + 6px)',
                  zIndex: 60,
                  width: 230,
                  padding: 10,
                  borderRadius: 8,
                  border: `1px solid ${cssVar('border-strong')}`,
                  background: cssVar('surface-solid'),
                  boxShadow: cssVar('shadow'),
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.4 }}>
                  {t('paf.fusionImportTab.moreDesc')}
                </div>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  {EXTRA_FORMATS.map((fmt) => {
                    const on = formats.includes(fmt);
                    return (
                      <button key={fmt} type="button" onClick={() => toggleFormat(fmt)} style={pillStyle(on)}>
                        {on && <Check size={11} />}
                        {LIBRARY_FORMAT_META[fmt].label}
                      </button>
                    );
                  })}
                </div>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11.5,
                    color: cssVar('text'),
                    paddingTop: 6,
                    borderTop: `1px solid ${cssVar('border')}`,
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={overwrite}
                    onChange={(e) => setOverwrite(e.target.checked)}
                  />
                  {t('paf.fusionImportTab.overwrite')}
                </label>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={!connected || isJobRunning || (selectedKeys.length === 0 && filtered.length === 0)}
            onClick={startImport}
            style={{
              ...primaryBtnStyle,
              marginLeft: 4,
              opacity: !connected || isJobRunning ? 0.5 : 1,
            }}
          >
            <Download size={14} />
            {selectedKeys.length > 0
              ? selectedExportedCount === selectedKeys.length
                ? t('paf.fusionImportTab.updateSelected', { count: selectedKeys.length })
                : t('paf.fusionImportTab.importSelected', { count: selectedKeys.length })
              : t('paf.fusionImportTab.importAllShown', { count: filtered.length })}
          </button>
        </div>
      </div>

      {/* Progress / Error bar — shown while running, on error, or with recent export batch items */}
      {(isJobRunning || errorMessage || (showExportItems && isJobRunning)) && (
        <div
          style={{
            padding: '10px 16px',
            borderBottom: `1px solid ${cssVar('border')}`,
            background: errorMessage && !isJobRunning ? cssVar('danger-bg') : cssVar('chrome'),
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
              <span
                style={{
                  fontSize: 12.5,
                  color: errorMessage && !isJobRunning ? cssVar('danger') : cssVar('text'),
                  fontWeight: 600,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {isJobRunning ? job?.message || t('paf.fusionImportTab.working') : errorMessage}
              </span>
              {isJobRunning && (
                <span
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    color: cssVar('accent'),
                    background: cssVar('accent-soft'),
                    border: `1px solid ${cssVar('accent-border')}`,
                    borderRadius: 99,
                    padding: '1px 8px',
                    flex: 'none',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {pct}%
                  {job?.kind === 'export' && exportItems.length > 1
                    ? ` · ${doneItemCount}/${exportItems.length}`
                    : ''}
                </span>
              )}
            </div>
            {isJobRunning && (
              <button type="button" onClick={() => void cancelActiveJob()} style={dangerBtnStyle}>
                <Square size={12} />
                {t('paf.fusionImportTab.stop')}
              </button>
            )}
          </div>

          {isJobRunning && (
            <div style={{ height: 6, borderRadius: 3, background: cssVar('border'), overflow: 'hidden' }}>
              <div
                style={{
                  width: `${Math.max(2, pct)}%`,
                  height: '100%',
                  background: cssVar('accent'),
                  transition: 'width 200ms ease',
                }}
              />
            </div>
          )}

          {/* Per-design live progress bars */}
          {isJobRunning && showExportItems && (
            <div
              className="gcad-scroll"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                maxHeight: 168,
                overflowY: 'auto',
                paddingTop: 2,
              }}
            >
              {exportItems.map((item) => {
                const isRunning = item.state === 'running';
                const isDone = item.state === 'done';
                const isFailed = item.state === 'failed';
                const barColor = isFailed
                  ? cssVar('danger')
                  : isDone
                    ? '#22c55e'
                    : isRunning
                      ? cssVar('accent')
                      : cssVar('border-strong');
                const elapsed = formatElapsed(item.startedAt, item.finishedAt);
                return (
                  <div
                    key={item.key}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 3,
                      padding: '5px 8px',
                      borderRadius: 6,
                      background: isRunning ? cssVar('surface-solid') : cssVar('section-bg'),
                      border: `1px solid ${isRunning ? cssVar('accent-border') : cssVar('border')}`,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        fontSize: 11.5,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          minWidth: 0,
                          flex: 1,
                        }}
                      >
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: '50%',
                            background: barColor,
                            flex: 'none',
                          }}
                        />
                        <span
                          style={{
                            fontWeight: isRunning ? 600 : 500,
                            color: cssVar('text'),
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.name}
                        </span>
                        <span
                          style={{
                            color: isFailed ? cssVar('danger') : cssVar('text-muted'),
                            fontSize: 11,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          · {item.message}
                        </span>
                      </div>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: isFailed ? cssVar('danger') : isDone ? '#22c55e' : cssVar('text-muted'),
                          flex: 'none',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {elapsed ? `${elapsed} · ` : ''}
                        {isDone ? '100%' : isFailed ? t('common.error') : `${item.percent}%`}
                      </span>
                    </div>
                    <div style={{ height: 4, borderRadius: 2, background: cssVar('border'), overflow: 'hidden' }}>
                      <div
                        style={{
                          width: `${isDone || isFailed ? 100 : item.state === 'queued' ? 0 : Math.max(3, item.percent)}%`,
                          height: '100%',
                          background: barColor,
                          transition: 'width 200ms ease',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Row 2: Prominent Search + Status Pills + Project + Quick Select */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          padding: '9px 16px',
          borderBottom: `1px solid ${cssVar('border')}`,
        }}
      >
        <div style={{ position: 'relative', flex: '1 1 240px', minWidth: 180 }}>
          <Search
            size={15}
            style={{
              position: 'absolute',
              left: 11,
              top: '50%',
              transform: 'translateY(-50%)',
              color: cssVar('text-muted'),
              pointerEvents: 'none',
            }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('paf.fusionImportTab.searchPlaceholder')}
            style={{
              width: '100%',
              height: 34,
              padding: '0 30px 0 34px',
              borderRadius: 8,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('input-bg'),
              color: cssVar('text'),
              fontSize: 13,
              boxSizing: 'border-box',
              outline: 'none',
            }}
          />
          {query && (
            <button
              type="button"
              aria-label={t('paf.pp.clearSearch')}
              onClick={() => setQuery('')}
              style={{
                position: 'absolute',
                right: 8,
                top: '50%',
                transform: 'translateY(-50%)',
                border: 'none',
                background: 'transparent',
                color: cssVar('text-muted'),
                cursor: 'pointer',
                padding: 2,
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          {(
            [
              ['all', t('paf.fusionImportTab.filterAll', { count: counts.total })],
              ...(counts.openCount > 0
                ? ([['open', t('paf.fusionImportTab.filterOpen', { count: counts.openCount })]] as const)
                : []),
              ['missing', t('paf.fusionImportTab.filterMissing', { count: counts.missing })],
              ['outdated', t('paf.fusionImportTab.filterOutdated', { count: counts.outdated })],
              ['exported', t('paf.fusionImportTab.filterExported', { count: counts.exported })],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setStatusFilter(id)} style={pillStyle(statusFilter === id)}>
              {label}
            </button>
          ))}
        </div>

        {projects.length > 0 && (
          <select
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            style={selectStyle}
          >
            <option value="">{t('paf.fusionImportTab.allProjects', { count: projects.length })}</option>
            {projects.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginLeft: 'auto' }}>
          <button type="button" onClick={selectMissing} style={secondaryBtnStyle}>
            {t('paf.fusionImportTab.selectMissing')}
          </button>
          {counts.outdated > 0 && (
            <button type="button" onClick={selectOutdated} style={secondaryBtnStyle}>
              {t('paf.fusionImportTab.selectOutdated')}
            </button>
          )}
          <button type="button" onClick={() => selectKeys(filtered.map((d) => d.key))} style={secondaryBtnStyle}>
            {t('paf.fusionImportTab.selectAll')}
          </button>
          {selectedKeys.length > 0 && (
            <button type="button" onClick={clearSelection} style={secondaryBtnStyle}>
              {t('paf.fusionImportTab.clearCount', { count: selectedKeys.length })}
            </button>
          )}
        </div>
      </div>

      {/* Design Checklist */}
      <div
        className="gcad-scroll"
        style={{ flex: 1, overflowY: 'auto', padding: '8px 16px 16px' }}
        onScroll={() => {
          if (contextMenu) setContextMenu(null);
        }}
      >
        {filtered.length === 0 ? (
          <div style={{ padding: 48, textAlign: 'center', color: cssVar('text-muted'), fontSize: 13 }}>
            {allEntries.length === 0
              ? t('paf.fusionImportTab.emptyNone')
              : t('paf.fusionImportTab.emptyFilter')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {filtered.map((entry) => (
              <ImportRow
                key={entry.key}
                entry={entry}
                checked={selectedSet.has(entry.key)}
                onToggle={(shiftKey) => handleRowToggle(entry.key, shiftKey)}
                onOpen={() => onOpenInLibrary(entry.key)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const menuW = 220;
                  const menuH = 140;
                  const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuW - 8));
                  const y = Math.min(e.clientY, Math.max(8, window.innerHeight - menuH - 8));
                  setContextMenu({ x, y, entry });
                }}
              />
            ))}
          </div>
        )}
      </div>

      {/* Right-click context menu for Import from Fusion rows */}
      {contextMenu && (() => {
        const { entry } = contextMenu;
        const isMultiTarget = selectedSet.has(entry.key) && selectedKeys.length > 1;
        const targetKeys = isMultiTarget ? selectedKeys : [entry.key];
        const isExported = Boolean(entry.hasStep || entry.hasDump || entry.hasManifest);
        return (
          <div
            role="menu"
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            style={{
              position: 'fixed',
              left: contextMenu.x,
              top: contextMenu.y,
              zIndex: 1200,
              minWidth: 210,
              padding: 4,
              borderRadius: 8,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('surface-solid'),
              boxShadow: cssVar('shadow'),
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
            }}
          >
            <div
              style={{
                padding: '5px 9px 4px',
                fontSize: 11,
                fontWeight: 600,
                color: cssVar('text-muted'),
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                maxWidth: 240,
              }}
            >
              {isMultiTarget ? t('paf.fusionImportTab.designsSelected', { count: targetKeys.length }) : entry.name}
            </div>
            {connected && !isJobRunning && (
              <button
                type="button"
                role="menuitem"
                style={contextMenuItemStyle}
                onClick={() => {
                  setContextMenu(null);
                  void exportKeys(targetKeys, {
                    formats,
                    walkTimeline,
                    overwrite: overwrite || isExported || isMultiTarget,
                  });
                }}
              >
                <Download size={13} />
                {isMultiTarget
                  ? t('paf.fusionImportTab.importUpdateSelected', { count: targetKeys.length })
                  : isExported
                    ? t('paf.fusionImportTab.updateInLibrary')
                    : t('paf.fusionImportTab.importToLibrary')}
              </button>
            )}
            {!isMultiTarget && connected && (
              <button
                type="button"
                role="menuitem"
                style={contextMenuItemStyle}
                onClick={() => {
                  setContextMenu(null);
                  void openInFusionApp(entry.key);
                }}
              >
                <ExternalLink size={13} />
                {t('paf.fusionImportTab.openInFusion')}
              </button>
            )}
            {!isMultiTarget && isExported && (
              <button
                type="button"
                role="menuitem"
                style={contextMenuItemStyle}
                onClick={() => {
                  setContextMenu(null);
                  onOpenInLibrary(entry.key);
                }}
              >
                <ExternalLink size={13} />
                {t('paf.fusionImportTab.viewInLibrary')}
              </button>
            )}
            <div style={{ height: 1, background: cssVar('border'), margin: '3px 4px' }} />
            <button
              type="button"
              role="menuitem"
              style={{ ...contextMenuItemStyle, color: cssVar('danger') }}
              onClick={() => {
                setContextMenu(null);
                void removeFromScanList(targetKeys);
              }}
            >
              <Trash2 size={13} />
              {isMultiTarget
                ? t('paf.fusionImportTab.removeManyScan', { count: targetKeys.length })
                : t('paf.fusionImportTab.removeScan')}
            </button>
          </div>
        );
      })()}
    </div>
  );
};

const ImportRow: React.FC<{
  entry: LibraryDesignEntry;
  checked: boolean;
  onToggle: (shiftKey: boolean) => void;
  onOpen: () => void;
  onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => void;
}> = ({ entry, checked, onToggle, onOpen, onContextMenu }) => {
  const t = useT();
  const isExported = Boolean(entry.hasStep || entry.hasDump || entry.hasManifest);
  const dumpOutdated = isDumpOutdated(entry);
  const needsUpdate = Boolean(entry.needsUpdate || dumpOutdated);
  const isCleanExported = isExported && !needsUpdate && !entry.lastError;
  return (
    <div
      onContextMenu={onContextMenu}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '8px 12px',
        borderRadius: 8,
        userSelect: 'none',
        border: `1px solid ${
          checked
            ? cssVar('accent-border-strong')
            : isCleanExported
              ? 'rgba(34, 197, 94, 0.42)'
              : cssVar('border')
        }`,
        background: checked
          ? cssVar('accent-soft')
          : isCleanExported
            ? 'rgba(34, 197, 94, 0.13)'
            : cssVar('section-bg'),
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={() => {}}
        onClick={(e) => {
          e.stopPropagation();
          onToggle(e.shiftKey);
        }}
        style={{ width: 16, height: 16, cursor: 'pointer', flex: 'none' }}
      />
      <div style={{ flex: 1, minWidth: 0, cursor: 'pointer' }} onClick={(e) => onToggle(e.shiftKey)}>
        <div
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: cssVar('text'),
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {entry.name}
        </div>
        <div
          style={{
            fontSize: 11.5,
            color: cssVar('text-muted'),
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {[entry.project, entry.folderPath || entry.folder].filter(Boolean).join(' / ') || t('paf.fusionImportTab.root')}
          {entry.version ? ` · v${entry.version}` : ''}
          {entry.totalBytes > 0 ? ` · ${formatBytes(entry.totalBytes)}` : ''}
        </div>
      </div>

      {/* Clear status badges */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 'none' }}>
        {entry.isOpen && (
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: cssVar('accent'),
              border: `1px solid ${cssVar('accent-border-strong')}`,
              background: cssVar('accent-soft'),
              padding: '2px 8px',
              borderRadius: 99,
            }}
          >
            {t('paf.fusionImportTab.openInFusionBadge')}
          </span>
        )}
        {entry.lastError && (
          <span
            title={entry.lastError}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              fontWeight: 600,
              color: cssVar('danger'),
              background: cssVar('danger-bg'),
              padding: '2px 7px',
              borderRadius: 99,
            }}
          >
            <AlertTriangle size={11} />
            {t('common.error')}
          </span>
        )}
        {needsUpdate ? (
          <span
            title={
              dumpOutdated
                ? t('paf.fusionImportTab.schemaOutdatedTitle', { ver: CURRENT_DUMP_VERSION })
                : t('paf.fusionImportTab.updatedInFusionTitle')
            }
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: cssVar('palette-construction'),
              border: `1px solid ${cssVar('palette-construction')}`,
              padding: '2px 8px',
              borderRadius: 99,
            }}
          >
            {dumpOutdated
              ? t('paf.fusionImportTab.needsUpdateVer', { ver: CURRENT_DUMP_VERSION })
              : t('paf.fusionImportTab.needsUpdate')}
          </span>
        ) : isExported ? (
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11,
              fontWeight: 600,
              color: '#22c55e',
              background: 'rgba(34, 197, 94, 0.12)',
              border: '1px solid rgba(34, 197, 94, 0.45)',
              padding: '2px 8px',
              borderRadius: 99,
            }}
          >
            <CheckCircle2 size={11} />
            {entry.hasDump
              ? t('paf.fusionImportTab.inLibraryFullDump')
              : entry.hasStep
                ? t('paf.fusionImportTab.inLibraryStep')
                : t('paf.fusionImportTab.inLibrary')}
          </span>
        ) : (
          <span
            style={{
              fontSize: 11,
              color: cssVar('text-muted'),
              border: `1px solid ${cssVar('border')}`,
              padding: '2px 8px',
              borderRadius: 99,
            }}
          >
            {t('paf.fusionImportTab.notImported')}
          </span>
        )}

        {isExported && (
          <button type="button" onClick={onOpen} style={secondaryBtnStyle}>
            {t('paf.fusionImportTab.view')}
          </button>
        )}
      </div>
    </div>
  );
};

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 32,
  padding: '0 13px',
  borderRadius: 7,
  border: `1px solid ${cssVar('accent-border-strong')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 12.5,
  fontWeight: 600,
  cursor: 'pointer',
};

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 30,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
};

const dangerBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 28,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('danger-border')}`,
  background: cssVar('danger-bg'),
  color: cssVar('danger'),
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
};

const selectStyle: CSSProperties = {
  height: 34,
  padding: '0 10px',
  borderRadius: 8,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 12,
  cursor: 'pointer',
};

const contextMenuItemStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '7px 9px',
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: cssVar('text'),
  fontSize: 12.5,
  fontWeight: 500,
  textAlign: 'left',
  cursor: 'pointer',
};

function pillStyle(active: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 28,
    padding: '0 10px',
    borderRadius: 99,
    border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
    background: active ? cssVar('accent-soft') : 'transparent',
    color: active ? cssVar('accent') : cssVar('text-muted'),
    fontSize: 11.5,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
  };
}
