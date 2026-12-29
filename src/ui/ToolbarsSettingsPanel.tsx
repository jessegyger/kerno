import { useRef, useState, type CSSProperties } from 'react';
import { CloudDownload, CloudUpload, Download, Keyboard, RotateCcw, SlidersHorizontal, Upload } from 'lucide-react';
import { CLOUD_SYNC_BUILD_ENABLED } from '../cloud/plans';
import { useCloudStore } from '../cloud/cloudStore';
import { cssVar } from './theme';
import {
  MAX_TOOLBAR_BUTTON_SIZE,
  MIN_TOOLBAR_BUTTON_SIZE,
  useToolbarStore,
} from './toolbarStore';
import { useToolDockStore } from './toolDockStore';
import { useSettingsStore } from './settingsStore';

export function ToolbarsSettingsPanel({ onClose }: { onClose: () => void }) {
  const buttonSize = useToolbarStore((s) => s.buttonSize);
  const workflowPreset = useToolbarStore((s) => s.workflowPreset);
  const fusionRibbonStyle = useToolbarStore((s) => s.fusionRibbonStyle);
  const toolbars = useToolbarStore((s) => s.toolbars);
  const cloudProfile = useToolbarStore((s) => s.cloudProfile);
  const setButtonSize = useToolbarStore((s) => s.setButtonSize);
  const setWorkflowPreset = useToolbarStore((s) => s.setWorkflowPreset);
  const setFusionRibbonStyle = useToolbarStore((s) => s.setFusionRibbonStyle);
  const resetFusionRibbonStyle = useToolbarStore((s) => s.resetFusionRibbonStyle);
  const setCustomizing = useToolbarStore((s) => s.setCustomizing);
  const resetToolbars = useToolbarStore((s) => s.resetToolbars);
  const exportWorkspaceProfile = useToolbarStore((s) => s.exportWorkspaceProfile);
  const importWorkspaceProfile = useToolbarStore((s) => s.importWorkspaceProfile);
  const applyCloudProfile = useToolbarStore((s) => s.applyCloudProfile);
  const markCurrentSavedToCloud = useToolbarStore((s) => s.markCurrentSavedToCloud);
  const resetAllToolLayouts = useToolDockStore((s) => s.resetAllToolLayouts);
  const customizedToolCount = useToolDockStore(
    (s) => new Set([...Object.keys(s.toolDocks), ...Object.keys(s.toolSizes)]).size,
  );

  const cloudUser = useCloudStore((s) => s.user);
  const flushPrefsSync = useCloudStore((s) => s.flushPrefsSync);

  const [statusMessage, setStatusMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleExport = () => {
    const profile = exportWorkspaceProfile();
    const json = JSON.stringify(profile, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'gcad-layout.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusMessage({ kind: 'ok', text: 'Exported gcad-layout.json' });
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = importWorkspaceProfile(parsed);
      if (res.ok) {
        setStatusMessage({ kind: 'ok', text: `Loaded layout from ${file.name}` });
      } else {
        setStatusMessage({ kind: 'err', text: res.error });
      }
    } catch {
      setStatusMessage({ kind: 'err', text: 'Could not read JSON layout file.' });
    }
  };

  const handleSaveCloud = async () => {
    setCloudBusy(true);
    setStatusMessage(null);
    try {
      markCurrentSavedToCloud();
      await flushPrefsSync();
      setStatusMessage({ kind: 'ok', text: 'Saved current toolbar layout to your synced cloud profile.' });
    } catch {
      setStatusMessage({ kind: 'err', text: 'Failed to save layout to cloud.' });
    } finally {
      setCloudBusy(false);
    }
  };

  const handleApplyCloud = () => {
    const ok = applyCloudProfile();
    if (ok) {
      setStatusMessage({ kind: 'ok', text: 'Applied toolbar layout from your synced cloud profile.' });
    } else {
      setStatusMessage({ kind: 'err', text: 'No saved cloud layout profile found yet.' });
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Toolbar Size & Customize Mode */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={cardTitleStyle}>Toolbar Size &amp; Arrangement</div>
            <div style={cardSubStyle}>
              {toolbars.length} {toolbars.length === 1 ? 'toolbar' : 'toolbars'} active · drag any toolbar by its grip handle, or right-click tools to pin &amp; tear off.
            </div>
          </div>
          <div style={{ display: 'inline-flex', gap: 8 }}>
            <button
              type="button"
              onClick={() => {
                setCustomizing(true);
                onClose();
              }}
              style={primaryBtnStyle}
            >
              <SlidersHorizontal size={13} />
              <span>Customize Toolbars</span>
            </button>
            <button
              type="button"
              onClick={() => {
                resetToolbars();
                setStatusMessage({ kind: 'ok', text: 'Toolbars reset to default.' });
              }}
              style={secondaryBtnStyle}
            >
              <RotateCcw size={13} />
              <span>Reset</span>
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5 }}>
            <span style={{ color: cssVar('text'), fontWeight: 500 }}>Button size</span>
            <span style={{ color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>
              {buttonSize} px
            </span>
          </div>
          <input
            type="range"
            aria-label="Toolbar button size"
            min={MIN_TOOLBAR_BUTTON_SIZE}
            max={MAX_TOOLBAR_BUTTON_SIZE}
            step={1}
            value={buttonSize}
            onChange={(e) => setButtonSize(Number(e.target.value))}
            style={{ width: '100%', accentColor: cssVar('accent') }}
          />
          <div style={{ display: 'inline-flex', gap: 6 }}>
            {([
              ['Compact', 32],
              ['Standard', 38],
              ['Large', 46],
            ] as const).map(([label, px]) => {
              const active = buttonSize === px;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => setButtonSize(px)}
                  style={{
                    ...secondaryBtnStyle,
                    height: 28,
                    padding: '0 10px',
                    fontSize: 11.5,
                    color: active ? cssVar('accent') : cssVar('text-muted'),
                    borderColor: active ? cssVar('accent-border') : cssVar('border'),
                    background: active ? cssVar('accent-soft') : 'transparent',
                  }}
                >
                  {label} ({px}px)
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Workflow Preset */}
      <section style={cardStyle}>
        <div style={cardTitleStyle}>Workflow Layout Preset</div>
        <div style={cardSubStyle}>
          Choose between the default minimalist icon toolbars or a Fusion 360-style labeled ribbon.
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10, marginTop: 10 }}>
          {([
            {
              id: 'minimal' as const,
              title: 'Minimal',
              desc: 'Compact icon-only toolbars, tear-off strips, magnetic snapping, and clean viewport space.',
            },
            {
              id: 'fusion' as const,
              title: 'Fusion 360 Ribbon',
              desc: 'Tabbed SOLID / SKETCH / CONSTRUCT / INSPECT ribbon with labeled Create & Modify groups.',
            },
          ]).map((preset) => {
            const active = workflowPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => setWorkflowPreset(preset.id)}
                style={{
                  textAlign: 'left',
                  padding: '10px 12px',
                  borderRadius: 9,
                  cursor: 'pointer',
                  border: `1px solid ${active ? cssVar('accent-border') : cssVar('border')}`,
                  background: active ? cssVar('accent-soft') : cssVar('section-bg'),
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, color: cssVar('text') }}>
                  <span>{preset.title}</span>
                  {active ? (
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 600,
                        padding: '1px 6px',
                        borderRadius: 99,
                        background: cssVar('accent'),
                        color: cssVar('accent-contrast'),
                      }}
                    >
                      Active
                    </span>
                  ) : null}
                </div>
                <div style={{ fontSize: 11.5, color: cssVar('text-muted'), marginTop: 3, lineHeight: 1.4 }}>
                  {preset.desc}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Fusion 360 Ribbon Appearance */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={cardTitleStyle}>Fusion Ribbon Appearance</div>
            <div style={cardSubStyle}>
              Customize tool labels, text size, icon spacing, and background opacity (also available via right-click on the Fusion ribbon).
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              resetFusionRibbonStyle();
              setStatusMessage({ kind: 'ok', text: 'Fusion Ribbon appearance reset to default.' });
            }}
            style={secondaryBtnStyle}
          >
            <RotateCcw size={13} />
            <span>Reset</span>
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 12 }}>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 12.5,
              color: cssVar('text'),
              cursor: 'pointer',
            }}
          >
            <span style={{ fontWeight: 500 }}>Show text labels under icons</span>
            <input
              type="checkbox"
              checked={fusionRibbonStyle.showLabels}
              onChange={(e) => setFusionRibbonStyle({ showLabels: e.target.checked })}
              style={{ accentColor: cssVar('accent'), cursor: 'pointer' }}
            />
          </label>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ fontSize: 12.5, fontWeight: 500, color: cssVar('text') }}>Category dropdowns</div>
            <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
              {([
                ['bottom', 'Below groups'],
                ['inline', 'Inline with tools'],
                ['topbar', 'Top bar (compact)'],
              ] as const).map(([id, label]) => {
                const active = fusionRibbonStyle.dropdownPlacement === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFusionRibbonStyle({ dropdownPlacement: id })}
                    style={{
                      ...secondaryBtnStyle,
                      height: 28,
                      padding: '0 10px',
                      fontSize: 11.5,
                      color: active ? cssVar('accent') : cssVar('text-muted'),
                      borderColor: active ? cssVar('accent-border') : cssVar('border'),
                      background: active ? cssVar('accent-soft') : 'transparent',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          {fusionRibbonStyle.dropdownPlacement === 'inline' ? (
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingLeft: 14,
                fontSize: 12,
                color: cssVar('text-muted'),
                cursor: 'pointer',
              }}
            >
              <span>Group tools by section (drag group edge to expand)</span>
              <input
                type="checkbox"
                checked={fusionRibbonStyle.inlineGrouped}
                onChange={(e) => setFusionRibbonStyle({ inlineGrouped: e.target.checked })}
                style={{ accentColor: cssVar('accent'), cursor: 'pointer' }}
              />
            </label>
          ) : null}

          {fusionRibbonStyle.dropdownPlacement === 'topbar' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingLeft: 14 }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                }}
              >
                <span>Show category names in top bar</span>
                <input
                  type="checkbox"
                  checked={fusionRibbonStyle.topbarShowLabels}
                  onChange={(e) => setFusionRibbonStyle({ topbarShowLabels: e.target.checked })}
                  style={{ accentColor: cssVar('accent'), cursor: 'pointer' }}
                />
              </label>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  fontSize: 12,
                  color: cssVar('text-muted'),
                  cursor: 'pointer',
                }}
              >
                <span>Free-move dropdowns across top bar</span>
                <input
                  type="checkbox"
                  checked={fusionRibbonStyle.topbarFreeMove}
                  onChange={(e) => setFusionRibbonStyle({ topbarFreeMove: e.target.checked })}
                  style={{ accentColor: cssVar('accent'), cursor: 'pointer' }}
                />
              </label>
            </div>
          ) : null}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5 }}>
              <span style={{ color: cssVar('text'), fontWeight: 500 }}>Icon size</span>
              <span style={{ color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>
                {buttonSize} px
              </span>
            </div>
            <input
              type="range"
              aria-label="Fusion Ribbon icon size"
              min={MIN_TOOLBAR_BUTTON_SIZE}
              max={MAX_TOOLBAR_BUTTON_SIZE}
              step={1}
              value={buttonSize}
              onChange={(e) => setButtonSize(Number(e.target.value))}
              style={{ width: '100%', accentColor: cssVar('accent') }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, opacity: fusionRibbonStyle.showLabels ? 1 : 0.45 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5 }}>
              <span style={{ color: cssVar('text'), fontWeight: 500 }}>Text size</span>
              <span style={{ color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>
                {fusionRibbonStyle.labelSize} px
              </span>
            </div>
            <input
              type="range"
              aria-label="Fusion Ribbon text size"
              min={6}
              max={24}
              step={1}
              disabled={!fusionRibbonStyle.showLabels}
              value={fusionRibbonStyle.labelSize}
              onChange={(e) => setFusionRibbonStyle({ labelSize: Number(e.target.value) })}
              style={{ width: '100%', accentColor: cssVar('accent') }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5 }}>
              <span style={{ color: cssVar('text'), fontWeight: 500 }}>Icon spacing</span>
              <span style={{ color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>
                {fusionRibbonStyle.iconSpacing} px
              </span>
            </div>
            <input
              type="range"
              aria-label="Fusion Ribbon icon spacing"
              min={0}
              max={32}
              step={1}
              value={fusionRibbonStyle.iconSpacing}
              onChange={(e) => setFusionRibbonStyle({ iconSpacing: Number(e.target.value) })}
              style={{ width: '100%', accentColor: cssVar('accent') }}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5 }}>
              <span style={{ color: cssVar('text'), fontWeight: 500 }}>Background opacity</span>
              <span style={{ color: cssVar('text-muted'), fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>
                {fusionRibbonStyle.opacity}%
              </span>
            </div>
            <input
              type="range"
              aria-label="Fusion Ribbon background opacity"
              min={0}
              max={100}
              step={5}
              value={fusionRibbonStyle.opacity}
              onChange={(e) => setFusionRibbonStyle({ opacity: Number(e.target.value) })}
              style={{ width: '100%', accentColor: cssVar('accent') }}
            />
          </div>
        </div>
      </section>

      {/* Cloud Layout Profile (opt-in apply) */}
      {CLOUD_SYNC_BUILD_ENABLED ? (
        <section style={cardStyle}>
          <div style={cardTitleStyle}>Synced Cloud Profile</div>
          <div style={cardSubStyle}>
            Store your custom toolbar layout, button size, and per-tool window positions &amp; sizes in your cloud account. Synced profiles are never auto-applied on sign-in — apply them explicitly whenever you want.
          </div>
          {cloudUser ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 10 }}>
              <button
                type="button"
                disabled={cloudBusy}
                onClick={() => void handleSaveCloud()}
                style={secondaryBtnStyle}
              >
                <CloudUpload size={14} />
                <span>{cloudBusy ? 'Saving…' : 'Save Layout to Cloud'}</span>
              </button>
              <button
                type="button"
                disabled={!cloudProfile}
                onClick={handleApplyCloud}
                style={{
                  ...primaryBtnStyle,
                  opacity: cloudProfile ? 1 : 0.45,
                  cursor: cloudProfile ? 'pointer' : 'not-allowed',
                }}
              >
                <CloudDownload size={14} />
                <span>Apply from Synced Profile</span>
              </button>
              {!cloudProfile ? (
                <span style={{ fontSize: 11.5, color: cssVar('text-faint') }}>
                  No layout saved to cloud yet.
                </span>
              ) : (
                <span style={{ fontSize: 11.5, color: cssVar('text-muted') }}>
                  Synced profile ready ({cloudProfile.toolbars.length} {cloudProfile.toolbars.length === 1 ? 'toolbar' : 'toolbars'}, {cloudProfile.buttonSize}px)
                </span>
              )}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: cssVar('text-faint'), marginTop: 8 }}>
              Sign in under Cloud &amp; Sync to save or apply layouts from your synced profile.
            </div>
          )}
        </section>
      ) : null}

      {/* Export / Import Layout JSON */}
      <section style={cardStyle}>
        <div style={cardTitleStyle}>Export &amp; Import Layout</div>
        <div style={cardSubStyle}>
          Back up or share your toolbar layout, button size, per-tool window positions &amp; sizes ({customizedToolCount} customized), and future custom keybindings as a JSON file.
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
          <button type="button" onClick={handleExport} style={secondaryBtnStyle}>
            <Download size={14} />
            <span>Export Layout (.json)</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            style={secondaryBtnStyle}
          >
            <Upload size={14} />
            <span>Import Layout (.json)</span>
          </button>
          <button
            type="button"
            disabled={customizedToolCount === 0}
            onClick={() => {
              resetAllToolLayouts();
              setStatusMessage({ kind: 'ok', text: 'Reset all tool window positions and sizes to default.' });
            }}
            style={{
              ...secondaryBtnStyle,
              opacity: customizedToolCount === 0 ? 0.45 : 1,
              cursor: customizedToolCount === 0 ? 'default' : 'pointer',
            }}
          >
            <RotateCcw size={14} />
            <span>Reset Tool Windows</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleImportFile(file);
              e.target.value = '';
            }}
          />
        </div>
      </section>

      {/* Custom Keybindings shortcut link */}
      <section style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Keyboard size={15} style={{ color: cssVar('accent') }} />
              <div style={cardTitleStyle}>Custom Keybindings</div>
            </div>
            <div style={{ ...cardSubStyle, marginTop: 4 }}>
              Customize keyboard shortcuts or load Fusion 360 defaults. All bindings travel with your exported layout file and synced cloud profile.
            </div>
          </div>
          <button
            type="button"
            onClick={() => useSettingsStore.getState().setSection('keybindings')}
            style={secondaryBtnStyle}
          >
            <Keyboard size={13} />
            <span>Open Keybindings</span>
          </button>
        </div>
      </section>

      {statusMessage ? (
        <div
          role="status"
          style={{
            padding: '8px 12px',
            borderRadius: 8,
            fontSize: 12,
            border: `1px solid ${statusMessage.kind === 'ok' ? cssVar('accent-border') : cssVar('danger')}`,
            background: statusMessage.kind === 'ok' ? cssVar('accent-soft') : cssVar('section-bg'),
            color: statusMessage.kind === 'ok' ? cssVar('text') : cssVar('danger'),
          }}
        >
          {statusMessage.text}
        </div>
      ) : null}
    </div>
  );
}

const cardStyle: CSSProperties = {
  padding: '14px 16px',
  borderRadius: 11,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('surface'),
};

const cardTitleStyle: CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  color: cssVar('text'),
};

const cardSubStyle: CSSProperties = {
  fontSize: 12,
  color: cssVar('text-muted'),
  marginTop: 2,
  lineHeight: 1.45,
};

const primaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 32,
  padding: '0 12px',
  borderRadius: 7,
  border: `1px solid ${cssVar('accent')}`,
  background: cssVar('accent'),
  color: cssVar('accent-contrast'),
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const secondaryBtnStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  height: 32,
  padding: '0 12px',
  borderRadius: 7,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};
