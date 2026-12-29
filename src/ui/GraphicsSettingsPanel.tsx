import type { CSSProperties } from 'react';
import { RotateCcw } from 'lucide-react';
import {
  DEFAULT_GRAPHICS_QUALITY,
  DRAG_RESOLUTION_PRESETS,
  OVERALL_RESOLUTION_PRESETS,
  type DragResolutionPreset,
  type OverallResolutionPreset,
} from '../kernel/tessQuality';
import { useSettingsStore } from './settingsStore';
import { useT } from '../i18n';
import { cssVar } from './theme';

const sectionTitleStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.07em',
  color: cssVar('text-muted'),
  marginBottom: 8,
};

const cardGridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
  gap: 8,
};

export function GraphicsSettingsPanel() {
  const t = useT();
  const quality = useSettingsStore((s) => s.graphicsQuality);
  const setGraphicsQuality = useSettingsStore((s) => s.setGraphicsQuality);
  const resetGraphicsQuality = useSettingsStore((s) => s.resetGraphicsQuality);

  const selectOverall = (presetId: OverallResolutionPreset) => {
    const spec = OVERALL_RESOLUTION_PRESETS.find((p) => p.id === presetId);
    setGraphicsQuality({
      overallPreset: presetId,
      customEnabled: false,
      ...(spec
        ? {
            customOverallTolMm: spec.tolerance,
            customOverallAngleDeg: spec.angle,
          }
        : {}),
    });
  };

  const selectDrag = (presetId: DragResolutionPreset) => {
    const spec = DRAG_RESOLUTION_PRESETS.find((p) => p.id === presetId);
    setGraphicsQuality({
      dragPreset: presetId,
      ...(spec && presetId !== 'match'
        ? {
            customDragTolMm: spec.tolerance ?? 0.14,
            customDragAngleDeg: spec.angle,
          }
        : {}),
    });
  };

  const isDefault =
    quality.overallPreset === DEFAULT_GRAPHICS_QUALITY.overallPreset &&
    quality.dragPreset === DEFAULT_GRAPHICS_QUALITY.dragPreset &&
    quality.crispDragEdges === DEFAULT_GRAPHICS_QUALITY.crispDragEdges &&
    !quality.customEnabled;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, color: cssVar('text') }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 600, color: cssVar('text') }}>
            {t('settings.graphics.title')}
          </div>
          <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2 }}>
            {t('settings.graphics.subtitle')}
          </div>
        </div>
        {!isDefault && (
          <button
            type="button"
            onClick={resetGraphicsQuality}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 10px',
              borderRadius: 6,
              border: `1px solid ${cssVar('border')}`,
              background: cssVar('section-bg'),
              color: cssVar('text'),
              fontSize: 12,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            <RotateCcw size={13} />
            {t('common.reset')}
          </button>
        )}
      </div>

      {/* 5 Overall Resolution Presets */}
      <div>
        <div style={sectionTitleStyle}>{t('settings.graphics.overall')}</div>
        <div style={cardGridStyle}>
          {OVERALL_RESOLUTION_PRESETS.map((preset) => {
            const selected = !quality.customEnabled && quality.overallPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => selectOverall(preset.id)}
                style={{
                  textAlign: 'left',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: `1px solid ${selected ? cssVar('accent-border-strong') : cssVar('border')}`,
                  background: selected ? cssVar('accent-soft') : cssVar('section-bg'),
                  color: cssVar('text'),
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>
                  {preset.label}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    fontFamily: 'monospace',
                    color: selected ? cssVar('accent') : cssVar('text-muted'),
                  }}
                >
                  {preset.tag}
                </span>
                <span style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.35 }}>
                  {preset.description}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Live Drag / Move Resolution */}
      <div>
        <div style={sectionTitleStyle}>{t('settings.graphics.liveDrag')}</div>
        <div style={cardGridStyle}>
          {DRAG_RESOLUTION_PRESETS.map((preset) => {
            const selected = !quality.customEnabled && quality.dragPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => selectDrag(preset.id)}
                style={{
                  textAlign: 'left',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: `1px solid ${selected ? cssVar('accent-border-strong') : cssVar('border')}`,
                  background: selected ? cssVar('accent-soft') : cssVar('section-bg'),
                  color: cssVar('text'),
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <span style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>
                  {preset.label}
                </span>
                <span style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.35 }}>
                  {preset.description}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Smart Edge Crispness */}
      <label
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: 10,
          padding: '10px 12px',
          borderRadius: 8,
          border: `1px solid ${cssVar('border')}`,
          background: cssVar('section-bg'),
          cursor: 'pointer',
        }}
      >
        <input
          type="checkbox"
          checked={quality.crispDragEdges}
          onChange={(e) => setGraphicsQuality({ crispDragEdges: e.target.checked })}
          style={{ marginTop: 2, accentColor: cssVar('accent') }}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontSize: 13, fontWeight: 500, color: cssVar('text') }}>
            {t('settings.graphics.crispEdges.title')}
          </span>
          <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
            {t('settings.graphics.crispEdges.body')}
          </span>
        </div>
      </label>

      {/* Custom Fine-Tuning */}
      <div
        style={{
          padding: '12px 14px',
          borderRadius: 8,
          border: `1px solid ${quality.customEnabled ? cssVar('accent-border-strong') : cssVar('border')}`,
          background: cssVar('section-bg'),
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', gap: 12 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>
              {t('settings.graphics.custom.title')}
            </div>
            <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
              {t('settings.graphics.custom.body')}
            </div>
          </div>
          <input
            type="checkbox"
            checked={quality.customEnabled}
            onChange={(e) => setGraphicsQuality({ customEnabled: e.target.checked })}
            style={{ accentColor: cssVar('accent') }}
          />
        </label>

        {quality.customEnabled && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
                {t('settings.graphics.custom.overallAngle')}{' '}
                <strong style={{ color: cssVar('text') }}>{quality.customOverallAngleDeg.toFixed(1)}°</strong>
              </span>
              <input
                type="range"
                min={1.5}
                max={60}
                step={0.5}
                value={quality.customOverallAngleDeg}
                onChange={(e) => setGraphicsQuality({ customOverallAngleDeg: Number(e.target.value) })}
                style={{ accentColor: cssVar('accent') }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
                {t('settings.graphics.custom.overallTol')}{' '}
                <strong style={{ color: cssVar('text') }}>
                  {quality.customOverallTolMm === null ? t('common.auto') : `${quality.customOverallTolMm.toFixed(2)} mm`}
                </strong>
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="range"
                  min={0.01}
                  max={2.5}
                  step={0.02}
                  value={quality.customOverallTolMm ?? 0.05}
                  onChange={(e) => setGraphicsQuality({ customOverallTolMm: Number(e.target.value) })}
                  style={{ flex: 1, accentColor: cssVar('accent') }}
                />
                <button
                  type="button"
                  onClick={() =>
                    setGraphicsQuality({
                      customOverallTolMm: quality.customOverallTolMm === null ? 0.15 : null,
                    })
                  }
                  style={{
                    fontSize: 11,
                    padding: '3px 8px',
                    borderRadius: 4,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('input-bg'),
                    color: cssVar('text'),
                    cursor: 'pointer',
                  }}
                >
                  {quality.customOverallTolMm === null ? t('settings.graphics.custom.manual') : t('common.auto')}
                </button>
              </div>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
                {t('settings.graphics.custom.dragAngle')}{' '}
                <strong style={{ color: cssVar('text') }}>{quality.customDragAngleDeg.toFixed(1)}°</strong>
              </span>
              <input
                type="range"
                min={3}
                max={60}
                step={1}
                value={quality.customDragAngleDeg}
                onChange={(e) => setGraphicsQuality({ customDragAngleDeg: Number(e.target.value) })}
                style={{ accentColor: cssVar('accent') }}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
                {t('settings.graphics.custom.dragTol')}{' '}
                <strong style={{ color: cssVar('text') }}>{quality.customDragTolMm.toFixed(2)} mm</strong>
              </span>
              <input
                type="range"
                min={0.02}
                max={2.5}
                step={0.02}
                value={quality.customDragTolMm}
                onChange={(e) => setGraphicsQuality({ customDragTolMm: Number(e.target.value) })}
                style={{ accentColor: cssVar('accent') }}
              />
            </label>
          </div>
        )}
      </div>
    </div>
  );
}
