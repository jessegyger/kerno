import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { ArrowLeftRight, Cable, ChevronDown, Cloud, Compass, Globe, Info, Keyboard, LayoutGrid, Monitor, Palette, Puzzle, RotateCcw, Search, Settings2, Sparkles, Wifi, X } from 'lucide-react';
import { CLOUD_SYNC_BUILD_ENABLED, formatBytes } from '../cloud/plans';
import { useCloudStore } from '../cloud/cloudStore';
import { ExportDialog, ImportDialog, InsertIntoDesignDialog } from './FileDialogs';
import { useSettingsStore, type SettingsIoMode, type SettingsSection } from './settingsStore';
import {
  SUPPORTED_LOCALES,
  detectBrowserLocale,
  useI18nStore,
  useT,
  type I18nKey,
  type LocalePreference,
} from '../i18n';
import { useSketchStore } from '../sketch/store';
import {
  TOKEN_GROUPS,
  THEME_PRESETS,
  THEME_TOKEN_META,
  baseTokens,
  cssVar,
  type ThemeTokenGroup,
  type ThemeTokenId,
} from './theme';
import { useThemeStore } from './themeStore';
import { AiSettingsPanel } from './ai/AiSettingsPanel';
import { AboutSettingsPanel } from './AboutSettingsPanel';
import { FusionBridgeSetupSection } from './FusionBridgeSetupPage';
import { NetworkSettingsPanel } from './NetworkSettingsPanel';
import { ToolbarsSettingsPanel } from './ToolbarsSettingsPanel';
import { GraphicsSettingsPanel } from './GraphicsSettingsPanel';
import { NavigationSettingsPanel } from './NavigationSettingsPanel';
import { KeybindingsSettingsPanel } from './KeybindingsSettingsPanel';
import { PluginsSettingsPanel } from './PluginsSettingsPanel';
import {
  SETTINGS_RESIZE_EDGES,
  dragSettingsFrame,
  loadSettingsFrame,
  saveSettingsFrame,
  type SettingsEdge,
  type SettingsFrame,
} from './settingsFrame';

const SECTIONS: { id: SettingsSection; label: string; icon: ReactNode; blurb: string }[] = [
  {
    id: 'general',
    label: 'General',
    icon: <Settings2 size={15} />,
    blurb: 'Units, snapping, and camera',
  },
  {
    id: 'appearance',
    label: 'Appearance',
    icon: <Palette size={15} />,
    blurb: 'Light / dark mode and every theme color',
  },
  {
    id: 'graphics',
    label: 'Graphics',
    icon: <Monitor size={15} />,
    blurb: 'Display resolution, live drag quality, and smart tessellation',
  },
  {
    id: 'navigation',
    label: 'Navigation',
    icon: <Compass size={15} />,
    blurb: 'Orbit, pan, and zoom presets, custom mouse bindings, and reverse zoom',
  },
  {
    id: 'toolbars',
    label: 'Toolbars & Layout',
    icon: <LayoutGrid size={15} />,
    blurb: 'Toolbar size, custom layouts, cloud profile, and export',
  },
  {
    id: 'keybindings',
    label: 'Keybindings',
    icon: <Keyboard size={15} />,
    blurb: 'Multi-key, mouse button, and S Pen bindings for tools, navigation, and edit controls',
  },
  {
    id: 'plugins',
    label: 'Plugins',
    icon: <Puzzle size={15} />,
    blurb: 'Load single-file .js CAD plugins and edit them live in the playground',
  },
  {
    id: 'import-export',
    label: 'Import / Export',
    icon: <ArrowLeftRight size={15} />,
    blurb: 'Bring CAD in or ship meshes, B-rep, and .krno',
  },
  {
    id: 'account',
    label: 'Cloud & Sync',
    icon: <Cloud size={15} />,
    blurb: 'Cross-device account sync and storage plan',
  },
  {
    id: 'network',
    label: 'Network',
    icon: <Wifi size={15} />,
    blurb: 'Local LAN broadcast, port, and server restart',
  },
  {
    id: 'ai',
    label: 'AI',
    icon: <Sparkles size={15} />,
    blurb: 'API keys, model, and thinking',
  },
  {
    id: 'fusion-bridge',
    label: 'Fusion bridge',
    icon: <Cable size={15} />,
    blurb: 'Paste the Fusion add-in and run it',
  },
  {
    id: 'about',
    label: 'About & Updates',
    icon: <Info size={15} />,
    blurb: 'Version info, automatic updates, and local server control',
  },
];

export function SettingsApp() {
  const t = useT();
  const open = useSettingsStore((s) => s.open);
  const section = useSettingsStore((s) => s.section);
  const setSection = useSettingsStore((s) => s.setSection);
  const closeSettings = useSettingsStore((s) => s.closeSettings);
  const ioMode = useSettingsStore((s) => s.ioMode);
  const setIoMode = useSettingsStore((s) => s.setIoMode);
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 720px)').matches : false,
  );
  const [frame, setFrame] = useState<SettingsFrame>(() =>
    typeof window === 'undefined'
      ? { x: 24, y: 24, w: 920, h: 720 }
      : loadSettingsFrame({ w: window.innerWidth, h: window.innerHeight }),
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 720px)');
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!open || narrow) return;
    setFrame(loadSettingsFrame({ w: window.innerWidth, h: window.innerHeight }));
  }, [open, narrow]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeSettings();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, closeSettings]);

  if (!open) return null;

  const active = SECTIONS.find((s) => s.id === section) ?? SECTIONS[0];
  const viewport = () => ({ w: window.innerWidth, h: window.innerHeight });
  const startDrag = (edge: SettingsEdge, event: ReactPointerEvent) => {
    if (narrow || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const start = frame;
    const onMove = (ev: PointerEvent) => {
      setFrame(dragSettingsFrame(start, ev.clientX - startX, ev.clientY - startY, edge, viewport()));
    };
    const onUp = (ev: PointerEvent) => {
      const next = dragSettingsFrame(start, ev.clientX - startX, ev.clientY - startY, edge, viewport());
      setFrame(next);
      saveSettingsFrame(next);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <div
      style={{ ...backdropStyle, padding: narrow ? 0 : undefined }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('settings.title')}
        style={{
          ...shellStyle,
          position: 'absolute',
          boxSizing: 'border-box',
          ...(narrow
            ? { left: 0, top: 0, width: '100%', height: '100%', maxWidth: '100%', maxHeight: '100%', borderRadius: 0 }
            : { left: frame.x, top: frame.y, width: frame.w, height: frame.h, maxWidth: 'none', maxHeight: 'none' }),
        }}
      >
        {!narrow
          ? SETTINGS_RESIZE_EDGES.map((edge) => (
              <div
                key={edge}
                data-settings-resize={edge}
                onPointerDown={(event) => startDrag(edge, event)}
                style={resizeHandleStyle(edge)}
              />
            ))
          : null}
        <div
          style={{
            display: 'flex',
            flex: 1,
            minHeight: 0,
            flexDirection: 'column',
            overflow: 'hidden',
            borderRadius: 'inherit',
          }}
        >
          <div
            style={{ ...headerStyle, cursor: narrow ? 'default' : 'grab' }}
            onPointerDown={(event) => {
              const target = event.target as HTMLElement | null;
              if (target?.closest('button, input, textarea, select, a')) return;
              startDrag('move', event);
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
              <img
                src="/favicon.svg"
                alt="Kerno"
                width={32}
                height={32}
                style={{
                  display: 'block',
                  width: 32,
                  height: 32,
                  borderRadius: 7,
                  flexShrink: 0,
                }}
              />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 600, color: cssVar('text') }}>{t('settings.title')}</div>
                <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2 }}>
                  {SECTION_BLURB_KEYS[active.id] ? t(SECTION_BLURB_KEYS[active.id]!) : active.blurb}
                </div>
              </div>
            </div>
            <button type="button" aria-label={t('settings.close')} onClick={closeSettings} style={closeBtnStyle}>
              <X size={16} />
            </button>
          </div>

          <SettingsSectionPane
            section={section}
            narrow={narrow}
            ioMode={ioMode}
            setIoMode={setIoMode}
            setSection={setSection}
            onClose={closeSettings}
            onChromePointerDown={(event) => startDrag('move', event)}
          />
        </div>
      </div>
    </div>
  );
}

const SECTION_LABEL_KEYS: Partial<Record<SettingsSection, I18nKey>> = {
  general: 'settings.nav.general',
  appearance: 'settings.nav.appearance',
  graphics: 'settings.nav.graphics',
  navigation: 'settings.nav.navigation',
  toolbars: 'settings.nav.toolbars',
  keybindings: 'settings.nav.keybindings',
  'import-export': 'settings.nav.importExport',
  account: 'settings.nav.account',
  network: 'settings.nav.network',
  ai: 'settings.nav.ai',
  'fusion-bridge': 'settings.nav.fusionBridge',
  about: 'settings.nav.about',
};

const SECTION_BLURB_KEYS: Partial<Record<SettingsSection, I18nKey>> = {
  general: 'settings.blurb.general',
  appearance: 'settings.blurb.appearance',
  graphics: 'settings.blurb.graphics',
  navigation: 'settings.blurb.navigation',
  toolbars: 'settings.blurb.toolbars',
  keybindings: 'settings.blurb.keybindings',
  'import-export': 'settings.blurb.importExport',
  account: 'settings.blurb.account',
  network: 'settings.blurb.network',
  ai: 'settings.blurb.ai',
  'fusion-bridge': 'settings.blurb.fusionBridge',
  about: 'settings.blurb.about',
};

export function SettingsSectionPane({
  section,
  narrow,
  ioMode,
  setIoMode,
  setSection,
  onClose,
  onChromePointerDown,
}: {
  section: SettingsSection;
  narrow: boolean;
  ioMode: SettingsIoMode;
  setIoMode: (mode: SettingsIoMode) => void;
  setSection: (section: SettingsSection) => void;
  onClose: () => void;
  onChromePointerDown?: (event: ReactPointerEvent<HTMLElement>) => void;
}) {
  const t = useT();
  const contentRef = useRef<HTMLDivElement>(null);
  const configured = useCloudStore((s) => s.configured);
  const user = useCloudStore((s) => s.user);
  const showCloudSection = CLOUD_SYNC_BUILD_ENABLED && (configured || Boolean(user));
  const visibleSections = showCloudSection ? SECTIONS : SECTIONS.filter((item) => item.id !== 'account');
  useEffect(() => {
    const node = contentRef.current;
    if (node) node.scrollTop = 0;
  }, [section]);

  return (
    <div
      style={{
        display: 'flex',
        flex: 1,
        minHeight: 0,
        flexDirection: narrow ? 'column' : 'row',
      }}
    >
      <nav
        aria-label={t('settings.sectionsAria')}
        className="gcad-scroll"
        onPointerDown={(event) => {
          const target = event.target as HTMLElement | null;
          if (target?.closest('button, input, textarea, select, a')) return;
          onChromePointerDown?.(event);
        }}
        style={{
          ...(narrow ? narrowNavStyle : sideNavStyle),
        }}
      >
        {visibleSections.map((item) => {
          const selected = item.id === section;
          const labelKey = SECTION_LABEL_KEYS[item.id];
          const label = labelKey ? t(labelKey) : item.label;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={selected ? 'page' : undefined}
              onClick={() => setSection(item.id)}
              style={navBtnStyle(selected, narrow)}
            >
              <span style={{ color: selected ? cssVar('accent') : cssVar('text-faint'), display: 'inline-flex' }}>
                {item.icon}
              </span>
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      <div ref={contentRef} className="gcad-scroll" data-settings-content style={contentStyle}>
        {section === 'import-export' && (
          <ImportExportSection ioMode={ioMode} setIoMode={setIoMode} onClose={onClose} />
        )}
        {section === 'appearance' && <AppearanceSection />}
        {section === 'graphics' && <GraphicsSettingsPanel />}
        {section === 'navigation' && <NavigationSettingsPanel />}
        {section === 'toolbars' && <ToolbarsSettingsPanel onClose={onClose} />}
        {section === 'keybindings' && <KeybindingsSettingsPanel />}
        {section === 'general' && <GeneralSection />}
        {section === 'account' && <AccountSection onClose={onClose} />}
        {section === 'network' && <NetworkSettingsPanel />}
        {section === 'ai' && <AiSettingsPanel />}
        {section === 'fusion-bridge' && <FusionBridgeSetupSection />}
        {section === 'plugins' && <PluginsSettingsPanel />}
        {section === 'about' && <AboutSettingsPanel />}
      </div>
    </div>
  );
}

function ImportExportSection({
  ioMode,
  setIoMode,
  onClose,
}: {
  ioMode: SettingsIoMode;
  setIoMode: (mode: SettingsIoMode) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div
        role="tablist"
        aria-label={t('settings.io.ariaLabel')}
        style={{
          display: 'inline-flex',
          alignSelf: 'flex-start',
          padding: 3,
          borderRadius: 9,
          background: cssVar('section-bg'),
          border: `1px solid ${cssVar('border')}`,
          gap: 2,
        }}
      >
        {([
          ['import', t('settings.io.import')],
          ['insert', t('settings.io.insert')],
          ['export', t('settings.io.export')],
        ] as const).map(([id, label]) => {
          const active = ioMode === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setIoMode(id)}
              style={{
                height: 30,
                padding: '0 14px',
                borderRadius: 7,
                border: 'none',
                cursor: 'pointer',
                fontSize: 12.5,
                fontWeight: 600,
                color: active ? cssVar('accent') : cssVar('text-faint'),
                background: active ? cssVar('accent-soft') : 'transparent',
              }}
            >
              {label}
            </button>
          );
        })}
      </div>

      {ioMode === 'import' ? (
        <ImportDialog open embedded onClose={onClose} />
      ) : ioMode === 'insert' ? (
        <InsertIntoDesignDialog open embedded onClose={onClose} />
      ) : (
        <ExportDialog open embedded onClose={onClose} />
      )}
    </div>
  );
}

function AppearanceSection() {
  const t = useT();
  const mode = useThemeStore((s) => s.mode);
  const overrides = useThemeStore((s) => s.overrides);
  const setMode = useThemeStore((s) => s.setMode);
  const setToken = useThemeStore((s) => s.setToken);
  const resetToken = useThemeStore((s) => s.resetToken);
  const resetAllOverrides = useThemeStore((s) => s.resetAllOverrides);
  const [groupFilter, setGroupFilter] = useState<ThemeTokenGroup | 'all'>('chrome');
  const [colorSearch, setColorSearch] = useState('');

  const tokens = useMemo(() => {
    return { ...baseTokens(mode), ...overrides } as Record<ThemeTokenId, string>;
  }, [mode, overrides]);

  const overrideCount = Object.keys(overrides).length;
  const normalizedQuery = colorSearch.trim().toLowerCase();

  const visible = THEME_TOKEN_META.filter((t) => {
    if (!normalizedQuery) return groupFilter === 'all' || t.group === groupFilter;
    const groupLabel = (TOKEN_GROUPS.find((g) => g.id === t.group)?.label ?? t.group).toLowerCase();
    const val = (tokens[t.id as ThemeTokenId] ?? '').toLowerCase();
    return (
      t.label.toLowerCase().includes(normalizedQuery) ||
      t.id.toLowerCase().includes(normalizedQuery) ||
      (t.hint ?? '').toLowerCase().includes(normalizedQuery) ||
      groupLabel.includes(normalizedQuery) ||
      val.includes(normalizedQuery)
    );
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <PlaceholderCard
        title={t('settings.appearance.preset.title')}
        body={t('settings.appearance.preset.body')}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {THEME_PRESETS.map((preset) => (
              <ModeChip
                key={preset.id}
                label={preset.label}
                active={mode === preset.id}
                onClick={() => setMode(preset.id)}
              />
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.4 }}>
            {THEME_PRESETS.find((p) => p.id === mode)?.blurb}
          </div>
        </div>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.appearance.colors.title')}
        body={t('settings.appearance.colors.body')}
      >
        <div style={searchBoxWrapStyle}>
          <Search size={13} style={{ color: cssVar('text-muted'), flex: 'none' }} />
          <input
            type="text"
            aria-label={t('settings.appearance.searchAria')}
            placeholder={t('settings.appearance.searchPlaceholder')}
            value={colorSearch}
            onChange={(e) => setColorSearch(e.target.value)}
            style={searchInputStyle}
            spellCheck={false}
          />
          {colorSearch ? (
            <button
              type="button"
              aria-label={t('settings.appearance.clearSearch')}
              onClick={() => setColorSearch('')}
              style={clearSearchBtnStyle}
            >
              <X size={12} />
            </button>
          ) : null}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, width: '100%' }}>
          <FilterChip
            label={t('settings.appearance.filter.chrome')}
            active={!normalizedQuery && groupFilter === 'chrome'}
            onClick={() => {
              setColorSearch('');
              setGroupFilter('chrome');
            }}
          />
          <FilterChip
            label={t('settings.appearance.filter.viewport')}
            active={!normalizedQuery && groupFilter === 'viewport'}
            onClick={() => {
              setColorSearch('');
              setGroupFilter('viewport');
            }}
          />
          <FilterChip
            label={t('settings.appearance.filter.planes')}
            active={!normalizedQuery && groupFilter === 'planes'}
            onClick={() => {
              setColorSearch('');
              setGroupFilter('planes');
            }}
          />
          <FilterChip
            label={t('settings.appearance.filter.analysis')}
            active={!normalizedQuery && groupFilter === 'analysis'}
            onClick={() => {
              setColorSearch('');
              setGroupFilter('analysis');
            }}
          />
          <FilterChip
            label={t('settings.appearance.filter.sketch')}
            active={!normalizedQuery && groupFilter === 'sketch'}
            onClick={() => {
              setColorSearch('');
              setGroupFilter('sketch');
            }}
          />
          <FilterChip
            label={t('settings.appearance.filter.gear')}
            active={!normalizedQuery && groupFilter === 'gear'}
            onClick={() => {
              setColorSearch('');
              setGroupFilter('gear');
            }}
          />
          <FilterChip
            label={t('settings.appearance.filter.all')}
            active={!normalizedQuery && groupFilter === 'all'}
            onClick={() => {
              setColorSearch('');
              setGroupFilter('all');
            }}
          />
          {overrideCount > 0 ? (
            <button
              type="button"
              onClick={resetAllOverrides}
              style={resetAllBtnStyle}
              title={t('settings.appearance.resetOverridesTitle')}
            >
              <RotateCcw size={12} />
              {t('settings.appearance.resetOverrides', { count: overrideCount })}
            </button>
          ) : null}
        </div>

        <div className="gcad-scroll" style={tokenListStyle}>
          {visible.length === 0 ? (
            <div style={{ padding: '18px 12px', textAlign: 'center', fontSize: 12, color: cssVar('text-muted') }}>
              {t('settings.appearance.noMatch', { query: colorSearch.trim() })}
            </div>
          ) : (
            visible.map((meta) => {
              const id = meta.id as ThemeTokenId;
              const value = tokens[id];
              const overridden = id in overrides;
              return (
                <TokenRow
                  key={id}
                  id={id}
                  label={meta.label}
                  group={meta.group}
                  kind={meta.kind}
                  hint={meta.hint}
                  value={value}
                  overridden={overridden}
                  editedLabel={t('settings.appearance.edited')}
                  onChange={(next) => setToken(id, next)}
                  onReset={() => resetToken(id)}
                />
              );
            })
          )}
        </div>

        <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45, marginTop: 4 }}>
          {t('settings.appearance.footnote')}
        </div>
      </PlaceholderCard>
    </div>
  );
}

function TokenRow({
  id,
  label,
  group,
  kind,
  hint,
  value,
  overridden,
  editedLabel,
  onChange,
  onReset,
}: {
  id: ThemeTokenId;
  label: string;
  group: ThemeTokenGroup;
  kind: 'hex' | 'css';
  hint?: string;
  value: string;
  overridden: boolean;
  editedLabel: string;
  onChange: (value: string) => void;
  onReset: () => void;
}) {
  const groupLabel = TOKEN_GROUPS.find((g) => g.id === group)?.label ?? group;
  const hexForPicker = kind === 'hex' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#888888';

  return (
    <div style={tokenRowStyle}>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontSize: 12.5, fontWeight: 600, color: cssVar('text') }}>{label}</div>
        <div style={{ fontSize: 10.5, color: cssVar('text-muted'), marginTop: 2 }}>
          {groupLabel} · <code style={{ fontSize: 10 }}>{id}</code>
          {overridden ? <span style={{ color: cssVar('accent'), marginLeft: 6 }}>{editedLabel}</span> : null}
        </div>
        {hint ? (
          <div style={{ fontSize: 10.5, color: cssVar('text-faint'), marginTop: 2 }}>{hint}</div>
        ) : null}
      </div>
      {kind === 'hex' ? (
        <input
          type="color"
          aria-label={`${label} color`}
          value={hexForPicker}
          onInput={(e) => onChange((e.target as HTMLInputElement).value)}
          onChange={(e) => onChange(e.target.value)}
          style={{
            width: 36,
            height: 28,
            padding: 0,
            border: `1px solid ${cssVar('border')}`,
            borderRadius: 6,
            background: 'transparent',
            cursor: 'pointer',
          }}
        />
      ) : (
        <span
          aria-hidden
          style={{
            width: 28,
            height: 28,
            borderRadius: 6,
            border: `1px solid ${cssVar('border')}`,
            background: value,
            flex: 'none',
          }}
        />
      )}
      <input
        type="text"
        aria-label={`${label} value`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={tokenTextStyle}
        spellCheck={false}
      />
      <button
        type="button"
        aria-label={`Reset ${label}`}
        disabled={!overridden}
        onClick={onReset}
        style={{
          ...resetTokenBtnStyle,
          opacity: overridden ? 1 : 0.35,
          cursor: overridden ? 'pointer' : 'default',
        }}
      >
        <RotateCcw size={12} />
      </button>
    </div>
  );
}

function GeneralSection() {
  const gridSnap = useSketchStore((s) => s.gridSnap);
  const setGridSnap = useSketchStore((s) => s.setGridSnap);
  const projection = useSettingsStore((s) => s.projection);
  const setProjection = useSettingsStore((s) => s.setProjection);
  const touchKeys = useSettingsStore((s) => s.touchKeys);
  const setTouchKeys = useSettingsStore((s) => s.setTouchKeys);
  const quickActions = useSettingsStore((s) => s.quickActions);
  const setQuickActions = useSettingsStore((s) => s.setQuickActions);
  const edgeReadout = useSettingsStore((s) => s.edgeReadout);
  const setEdgeReadout = useSettingsStore((s) => s.setEdgeReadout);
  const showPerfLog = useSettingsStore((s) => s.showPerfLog);
  const setShowPerfLog = useSettingsStore((s) => s.setShowPerfLog);
  const showVersionStamp = useSettingsStore((s) => s.showVersionStamp);
  const setShowVersionStamp = useSettingsStore((s) => s.setShowVersionStamp);
  const confirmBeforeClose = useSettingsStore((s) => s.confirmBeforeClose);
  const setConfirmBeforeClose = useSettingsStore((s) => s.setConfirmBeforeClose);
  const t = useT();
  const localePref = useI18nStore((s) => s.preference);
  const setLocalePref = useI18nStore((s) => s.setPreference);
  const detectedCode = detectBrowserLocale();
  const detectedMeta =
    SUPPORTED_LOCALES.find((l) => l.code === detectedCode) ??
    SUPPORTED_LOCALES.find((l) => l.code === 'en') ??
    SUPPORTED_LOCALES[0]!;
  const autoLookAtSketch = useSettingsStore((s) => s.autoLookAtSketch);
  const setAutoLookAtSketch = useSettingsStore((s) => s.setAutoLookAtSketch);
  const showGroundGrid = useSettingsStore((s) => s.showGroundGrid);
  const setShowGroundGrid = useSettingsStore((s) => s.setShowGroundGrid);
  const displayUnit = useSettingsStore((s) => s.displayUnit);
  const setDisplayUnit = useSettingsStore((s) => s.setDisplayUnit);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <PlaceholderCard
        title={t('settings.language.title')}
        body={t('settings.language.body')}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
          <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', width: 'fit-content', minWidth: 230, maxWidth: '100%' }}>
            <Globe
              size={15}
              style={{
                position: 'absolute',
                left: 11,
                pointerEvents: 'none',
                color: cssVar('accent'),
              }}
            />
            <select
              aria-label={t('settings.language.title')}
              value={localePref}
              onChange={(e) => setLocalePref(e.target.value as LocalePreference)}
              style={{
                appearance: 'none',
                WebkitAppearance: 'none',
                width: '100%',
                padding: '7px 34px 7px 34px',
                borderRadius: 8,
                border: `1px solid ${cssVar('border-strong')}`,
                background: cssVar('surface-strong'),
                color: cssVar('text'),
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              <option value="auto" style={{ background: cssVar('surface-strong'), color: cssVar('text') }}>
                {t('settings.language.auto', { detected: detectedMeta.nativeName })}
              </option>
              {SUPPORTED_LOCALES.map((loc) => (
                <option
                  key={loc.code}
                  value={loc.code}
                  style={{ background: cssVar('surface-strong'), color: cssVar('text') }}
                >
                  {loc.nativeName}{loc.nativeName !== loc.englishName ? ` — ${loc.englishName}` : ''}
                </option>
              ))}
            </select>
            <ChevronDown
              size={14}
              style={{
                position: 'absolute',
                right: 11,
                pointerEvents: 'none',
                color: cssVar('text-muted'),
              }}
            />
          </div>
          <div style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.4 }}>
            {t('settings.language.note')}
          </div>
        </div>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.snapGrid.title')}
        body={t('settings.general.snapGrid.body')}
      >
        <SwitchRow label={t('settings.general.snapGrid.title')} checked={gridSnap} onChange={setGridSnap} />
        <span style={{ fontSize: 12, fontWeight: 600, color: gridSnap ? cssVar('accent') : cssVar('text-faint') }}>
          {gridSnap ? t('common.on') : t('common.off')}
        </span>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.groundGrid.title')}
        body={t('settings.general.groundGrid.body')}
      >
        <SwitchRow label={t('settings.general.groundGrid.aria')} checked={showGroundGrid} onChange={setShowGroundGrid} />
        <span style={{ fontSize: 12, fontWeight: 600, color: showGroundGrid ? cssVar('accent') : cssVar('text-faint') }}>
          {showGroundGrid ? t('common.on') : t('common.off')}
        </span>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.projection.title')}
        body={t('settings.general.projection.body')}
      >
        <ModeChip
          label={t('settings.general.projection.isometric')}
          active={projection === 'isometric'}
          onClick={() => setProjection('isometric')}
        />
        <ModeChip
          label={t('settings.general.projection.perspective')}
          active={projection === 'perspective'}
          onClick={() => setProjection('perspective')}
        />
        <ModeChip
          label={t('settings.general.projection.perspectiveOrtho')}
          active={projection === 'perspective-ortho'}
          onClick={() => setProjection('perspective-ortho')}
        />
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.touchKeys.title')}
        body={t('settings.general.touchKeys.body')}
      >
        <ModeChip
          label={t('settings.general.autoTabletPhone')}
          active={touchKeys === 'auto'}
          onClick={() => setTouchKeys('auto')}
        />
        <ModeChip
          label={t('settings.general.alwaysOn')}
          active={touchKeys === 'on'}
          onClick={() => setTouchKeys('on')}
        />
        <ModeChip
          label={t('common.off')}
          active={touchKeys === 'off'}
          onClick={() => setTouchKeys('off')}
        />
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.quickActions.title')}
        body={t('settings.general.quickActions.body')}
      >
        <ModeChip
          label={t('settings.general.autoTabletPhone')}
          active={quickActions === 'auto'}
          onClick={() => setQuickActions('auto')}
        />
        <ModeChip
          label={t('settings.general.alwaysOn')}
          active={quickActions === 'on'}
          onClick={() => setQuickActions('on')}
        />
        <ModeChip
          label={t('common.off')}
          active={quickActions === 'off'}
          onClick={() => setQuickActions('off')}
        />
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.edgeReadout.title')}
        body={t('settings.general.edgeReadout.body')}
      >
        <ModeChip
          label={t('settings.general.edgeReadout.topCenter')}
          active={edgeReadout === 'top-center'}
          onClick={() => setEdgeReadout('top-center')}
        />
        <ModeChip
          label={t('settings.general.edgeReadout.withQuickActions')}
          active={edgeReadout === 'quick-actions'}
          onClick={() => setEdgeReadout('quick-actions')}
        />
        <ModeChip
          label={t('common.off')}
          active={edgeReadout === 'off'}
          onClick={() => setEdgeReadout('off')}
        />
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.autoLookAtSketch.title')}
        body={t('settings.general.autoLookAtSketch.body')}
      >
        <SwitchRow label={t('settings.general.autoLookAtSketch.title')} checked={autoLookAtSketch} onChange={setAutoLookAtSketch} />
        <span style={{ fontSize: 12, fontWeight: 600, color: autoLookAtSketch ? cssVar('accent') : cssVar('text-faint') }}>
          {autoLookAtSketch ? t('common.on') : t('common.off')}
        </span>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.perfLog.title')}
        body={t('settings.general.perfLog.body')}
      >
        <SwitchRow label={t('settings.general.perfLog.aria')} checked={showPerfLog} onChange={setShowPerfLog} />
        <span style={{ fontSize: 12, fontWeight: 600, color: showPerfLog ? cssVar('accent') : cssVar('text-faint') }}>
          {showPerfLog ? t('common.on') : t('common.off')}
        </span>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.versionStamp.title')}
        body={t('settings.general.versionStamp.body')}
      >
        <SwitchRow label={t('settings.general.versionStamp.aria')} checked={showVersionStamp} onChange={setShowVersionStamp} />
        <span style={{ fontSize: 12, fontWeight: 600, color: showVersionStamp ? cssVar('accent') : cssVar('text-faint') }}>
          {showVersionStamp ? t('common.on') : t('common.off')}
        </span>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.confirmClose.title')}
        body={t('settings.general.confirmClose.body')}
      >
        <SwitchRow label={t('settings.general.confirmClose.title')} checked={confirmBeforeClose} onChange={setConfirmBeforeClose} />
        <span style={{ fontSize: 12, fontWeight: 600, color: confirmBeforeClose ? cssVar('accent') : cssVar('text-faint') }}>
          {confirmBeforeClose ? t('common.on') : t('common.off')}
        </span>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.defaultUnits.title')}
        body={t('settings.general.defaultUnits.body')}
      >
        <ModeChip
          label={t('settings.general.units.mm')}
          active={displayUnit === 'mm'}
          onClick={() => setDisplayUnit('mm')}
        />
        <ModeChip
          label={t('settings.general.units.cm')}
          active={displayUnit === 'cm'}
          onClick={() => setDisplayUnit('cm')}
        />
        <ModeChip
          label={t('settings.general.units.in')}
          active={displayUnit === 'in'}
          onClick={() => setDisplayUnit('in')}
        />
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.general.autosave.title')}
        body={t('settings.general.autosave.body')}
      >
        <OptionChip active label={t('settings.general.autosave.onLocal')} />
      </PlaceholderCard>
    </div>
  );
}

function AccountSection({ onClose }: { onClose: () => void }) {
  const t = useT();
  const user = useCloudStore((s) => s.user);
  const allowance = useCloudStore((s) => s.allowance);
  const usage = useCloudStore((s) => s.usage);
  const billingEnabled = useCloudStore((s) => s.billingEnabled);
  const prefsSyncStatus = useCloudStore((s) => s.prefsSyncStatus);
  const lastPrefsSyncedAt = useCloudStore((s) => s.lastPrefsSyncedAt);
  const autoSyncAll = useCloudStore((s) => s.autoSyncAll);
  const autoSyncBusy = useCloudStore((s) => s.autoSyncBusy);
  const setAutoSyncAll = useCloudStore((s) => s.setAutoSyncAll);
  const syncAllLocalToCloud = useCloudStore((s) => s.syncAllLocalToCloud);
  const openAuthModal = useCloudStore((s) => s.openAuthModal);
  const openBillingPortal = useCloudStore((s) => s.openBillingPortal);
  const flushPrefsSync = useCloudStore((s) => s.flushPrefsSync);
  const flushAllSync = useCloudStore((s) => s.flushAllSync);
  const signOut = useCloudStore((s) => s.signOut);

  if (!user) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <PlaceholderCard
          title={t('settings.account.optional.title')}
          body={t('settings.account.optional.body')}
        >
          <button
            type="button"
            onClick={() => {
              onClose();
              openAuthModal();
            }}
            style={optionChipStyle(true, false)}
          >
            {t('settings.account.signInFree')}
          </button>
        </PlaceholderCard>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <PlaceholderCard
        title={user.name || user.email}
        body={t('settings.account.signedInBody', {
          provider: user.provider === 'google' ? 'Google' : 'GitHub',
          email: user.email,
          plan: allowance.name,
        })}
      >
        <button
          type="button"
          onClick={() => {
            onClose();
            openAuthModal();
          }}
          style={optionChipStyle(true, false)}
        >
          {user.tier === 'pro' ? t('settings.account.viewPlan') : t('settings.account.upgradePlan')}
        </button>
        {user.tier !== 'free' && billingEnabled ? (
          <button type="button" onClick={() => void openBillingPortal()} style={optionChipStyle(false, false)}>
            {t('settings.account.manageBilling')}
          </button>
        ) : null}
        <button type="button" onClick={() => void signOut()} style={optionChipStyle(false, false)}>
          {t('settings.account.signOut')}
        </button>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.account.storage.title')}
        body={t('settings.account.storage.body', {
          count: usage.designCount,
          maxDesigns: allowance.maxDesigns,
          used: formatBytes(usage.totalBytes),
          maxTotal: formatBytes(allowance.maxTotalBytes),
          maxDesign: formatBytes(allowance.maxDesignBytes),
        })}
      >
        <OptionChip
          active
          label={t('settings.account.storage.slots', { count: usage.designCount, maxDesigns: allowance.maxDesigns })}
        />
        <OptionChip label={t('settings.account.storage.used', { used: formatBytes(usage.totalBytes) })} />
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.account.autoSync.title')}
        body={
          autoSyncAll
            ? t('settings.account.autoSync.onBody')
            : t('settings.account.autoSync.offBody')
        }
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <SwitchRow
            label={t('settings.account.autoSync.title')}
            checked={autoSyncAll}
            onChange={(next) => void setAutoSyncAll(next)}
          />
          <button
            type="button"
            disabled={autoSyncBusy}
            onClick={() => void syncAllLocalToCloud()}
            style={optionChipStyle(false, false)}
          >
            {autoSyncBusy ? t('settings.account.autoSync.uploading') : t('settings.account.autoSync.syncAllNow')}
          </button>
        </div>
      </PlaceholderCard>

      <PlaceholderCard
        title={t('settings.account.prefs.title')}
        body={
          lastPrefsSyncedAt
            ? t('settings.account.prefs.syncedBody', { when: new Date(lastPrefsSyncedAt).toLocaleString() })
            : t('settings.account.prefs.defaultBody')
        }
      >
        <button
          type="button"
          onClick={() => {
            void flushPrefsSync();
            void flushAllSync();
            if (autoSyncAll) void syncAllLocalToCloud();
          }}
          style={optionChipStyle(prefsSyncStatus === 'synced', false)}
        >
          {prefsSyncStatus === 'syncing' || autoSyncBusy
            ? t('settings.account.prefs.syncing')
            : t('settings.account.prefs.syncNow')}
        </button>
        <OptionChip
          label={
            prefsSyncStatus === 'error'
              ? t('settings.account.prefs.statusError')
              : prefsSyncStatus === 'synced'
                ? t('settings.account.prefs.statusSynced')
                : t('settings.account.prefs.statusReady')
          }
        />
      </PlaceholderCard>
    </div>
  );
}

function SwitchRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      style={switchTrackStyle(checked)}
    >
      <span aria-hidden style={switchKnobStyle(checked)} />
    </button>
  );
}

function PlaceholderCard({
  title,
  body,
  children,
}: {
  title: string;
  body: string;
  children?: ReactNode;
}) {
  return (
    <section
      style={{
        padding: '14px 16px',
        borderRadius: 10,
        background: cssVar('section-bg'),
        border: `1px solid ${cssVar('border-muted')}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div>
        <div style={{ fontSize: 13.5, fontWeight: 600, color: cssVar('text') }}>{title}</div>
        <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 4, lineHeight: 1.45 }}>{body}</div>
      </div>
      {children ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>{children}</div>
      ) : null}
    </section>
  );
}

function ModeChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} style={optionChipStyle(active, false)}>
      {label}
    </button>
  );
}

function FilterChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} style={optionChipStyle(active, false)}>
      {label}
    </button>
  );
}

function OptionChip({
  label,
  active = false,
  disabled = false,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
}) {
  return <span style={optionChipStyle(active, disabled)}>{label}</span>;
}

function optionChipStyle(active: boolean, disabled: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    height: 28,
    padding: '0 11px',
    borderRadius: 7,
    fontSize: 12,
    fontWeight: 600,
    border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
    background: active ? cssVar('accent-soft') : cssVar('section-bg'),
    color: disabled ? cssVar('text-disabled') : active ? cssVar('accent') : cssVar('text'),
    opacity: disabled ? 0.75 : 1,
    cursor: disabled ? 'default' : 'pointer',
  };
}

function switchTrackStyle(on: boolean): CSSProperties {
  return {
    position: 'relative',
    width: 42,
    height: 24,
    padding: 0,
    borderRadius: 999,
    border: `1px solid ${on ? cssVar('accent-border-strong') : cssVar('border')}`,
    background: on ? cssVar('accent-soft') : cssVar('section-bg'),
    cursor: 'pointer',
    flex: 'none',
    transition: 'background 120ms ease, border-color 120ms ease',
  };
}

function switchKnobStyle(on: boolean): CSSProperties {
  return {
    position: 'absolute',
    top: 2,
    left: on ? 20 : 2,
    width: 18,
    height: 18,
    borderRadius: '50%',
    background: on ? cssVar('accent') : cssVar('text-faint'),
    transition: 'left 120ms ease, background 120ms ease',
  };
}

const backdropStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 210,
  background: 'transparent',
};

const shellStyle: CSSProperties = {
  borderRadius: 14,
  background: cssVar('surface'),
  border: `1px solid ${cssVar('border')}`,
  boxShadow: cssVar('shadow'),
  color: cssVar('text'),
  display: 'flex',
  flexDirection: 'column',
  overflow: 'visible',
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '15px 20px',
  borderBottom: `1px solid ${cssVar('border-muted')}`,
  flex: 'none',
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

const sideNavStyle: CSSProperties = {
  width: 200,
  flex: 'none',
  padding: 12,
  borderRight: `1px solid ${cssVar('border-muted')}`,
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  overflowY: 'auto',
  background: cssVar('nav-bg'),
};

const narrowNavStyle: CSSProperties = {
  flex: 'none',
  padding: '10px 12px',
  borderBottom: `1px solid ${cssVar('border-muted')}`,
  display: 'flex',
  flexDirection: 'row',
  gap: 6,
  overflowX: 'auto',
  background: cssVar('nav-bg'),
};

function resizeHandleStyle(edge: (typeof SETTINGS_RESIZE_EDGES)[number]): CSSProperties {
  const corner = edge.length === 2;
  const horizontal = edge === 'n' || edge === 's';
  const cursor =
    edge === 'n' || edge === 's'
      ? 'ns-resize'
      : edge === 'e' || edge === 'w'
        ? 'ew-resize'
        : edge === 'ne' || edge === 'sw'
          ? 'nesw-resize'
          : 'nwse-resize';
  return {
    position: 'absolute',
    zIndex: 2,
    touchAction: 'none',
    cursor,
    ...(edge.includes('n') ? { top: 0 } : null),
    ...(edge.includes('s') ? { bottom: 0 } : null),
    ...(edge.includes('w') ? { left: 0 } : null),
    ...(edge.includes('e') ? { right: 0 } : null),
    ...(corner
      ? { width: 22, height: 22, margin: -6 }
      : horizontal
        ? { left: 16, right: 16, height: 14, marginTop: edge.includes('n') ? -6 : 0, marginBottom: edge.includes('s') ? -6 : 0 }
        : { top: 16, bottom: 16, width: 14, marginLeft: edge.includes('w') ? -6 : 0, marginRight: edge.includes('e') ? -6 : 0 }),
  };
}

function navBtnStyle(selected: boolean, narrow: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 9,
    height: narrow ? 34 : 38,
    padding: narrow ? '0 12px' : '0 12px',
    borderRadius: 8,
    border: `1px solid ${selected ? cssVar('accent-border') : 'transparent'}`,
    background: selected ? cssVar('accent-soft') : 'transparent',
    color: selected ? cssVar('text') : cssVar('text'),
    fontSize: 13,
    fontWeight: selected ? 600 : 500,
    cursor: 'pointer',
    textAlign: 'left',
    whiteSpace: 'nowrap',
    justifyContent: narrow ? 'center' : 'flex-start',
    opacity: selected ? 1 : 0.85,
  };
}

const contentStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflowY: 'auto',
  padding: '16px 18px 20px',
};

const tokenListStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  width: '100%',
  maxHeight: 340,
  overflowY: 'auto',
  paddingRight: 4,
};

const tokenRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '8px 10px',
  borderRadius: 8,
  border: `1px solid ${cssVar('border-muted')}`,
  background: cssVar('chrome-inset'),
};

const tokenTextStyle: CSSProperties = {
  width: 148,
  height: 28,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  fontSize: 11.5,
  padding: '0 8px',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
};

const resetTokenBtnStyle: CSSProperties = {
  width: 28,
  height: 28,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-faint'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
};

const searchBoxWrapStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  height: 32,
  padding: '0 10px',
  borderRadius: 8,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
};

const searchInputStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: '100%',
  border: 'none',
  outline: 'none',
  background: 'transparent',
  color: cssVar('text'),
  fontSize: 12.5,
};

const clearSearchBtnStyle: CSSProperties = {
  width: 20,
  height: 20,
  borderRadius: 5,
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  padding: 0,
};

const resetAllBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 28,
  padding: '0 10px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-faint'),
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  marginLeft: 'auto',
};
