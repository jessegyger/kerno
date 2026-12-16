import type { CSSProperties } from 'react';
import { AlertTriangle, RotateCcw, Usb } from 'lucide-react';
import {
  bindingLabel,
  DEFAULT_NAVIGATION_SETTINGS,
  findNavigationConflicts,
  MOUSE_NAV_BINDING_OPTIONS,
  NAVIGATION_PRESETS,
  type MouseNavBinding,
} from '../viewport/navigationConfig';
import { useSpaceMouseStore } from '../viewport/spaceMouse';
import { useSettingsStore } from './settingsStore';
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
  gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
  gap: 8,
};

const selectStyle: CSSProperties = {
  padding: '6px 10px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface'),
  color: cssVar('text'),
  fontSize: 12,
  fontWeight: 500,
  cursor: 'pointer',
  minWidth: 165,
};

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 12,
  padding: '8px 12px',
  borderRadius: 8,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
};

export function NavigationSettingsPanel() {
  const nav = useSettingsStore((s) => s.navigation);
  const setNavigation = useSettingsStore((s) => s.setNavigation);
  const applyNavigationPreset = useSettingsStore((s) => s.applyNavigationPreset);
  const resetNavigation = useSettingsStore((s) => s.resetNavigation);
  const smSupported = useSpaceMouseStore((s) => s.supported);
  const smConnected = useSpaceMouseStore((s) => s.connected);
  const smDeviceName = useSpaceMouseStore((s) => s.deviceName);
  const smError = useSpaceMouseStore((s) => s.error);
  const smConnect = useSpaceMouseStore((s) => s.connect);
  const smDisconnect = useSpaceMouseStore((s) => s.disconnect);

  const conflicts = findNavigationConflicts(nav);

  const updateBinding = (
    key: 'orbit' | 'orbitAlt' | 'pan' | 'panAlt' | 'dragZoom',
    value: MouseNavBinding,
  ) => {
    setNavigation({ preset: 'custom', [key]: value });
  };

  const isDefault =
    nav.preset === DEFAULT_NAVIGATION_SETTINGS.preset &&
    (nav.orbitMode ?? 'free') === DEFAULT_NAVIGATION_SETTINGS.orbitMode &&
    nav.orbit === DEFAULT_NAVIGATION_SETTINGS.orbit &&
    nav.orbitAlt === DEFAULT_NAVIGATION_SETTINGS.orbitAlt &&
    nav.pan === DEFAULT_NAVIGATION_SETTINGS.pan &&
    nav.panAlt === DEFAULT_NAVIGATION_SETTINGS.panAlt &&
    nav.dragZoom === DEFAULT_NAVIGATION_SETTINGS.dragZoom &&
    nav.reverseZoom === DEFAULT_NAVIGATION_SETTINGS.reverseZoom &&
    Math.abs(nav.zoomSpeed - DEFAULT_NAVIGATION_SETTINGS.zoomSpeed) < 1e-4 &&
    Math.abs(nav.orbitSpeed - DEFAULT_NAVIGATION_SETTINGS.orbitSpeed) < 1e-4 &&
    Math.abs(nav.panSpeed - DEFAULT_NAVIGATION_SETTINGS.panSpeed) < 1e-4 &&
    Math.abs((nav.spaceMouseSpeed ?? 1) - (DEFAULT_NAVIGATION_SETTINGS.spaceMouseSpeed ?? 1)) < 1e-4 &&
    Boolean(nav.spaceMouseInvert) === Boolean(DEFAULT_NAVIGATION_SETTINGS.spaceMouseInvert);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 740, color: cssVar('text') }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 600, color: cssVar('text') }}>Navigation & Camera Controls</div>
          <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2 }}>
            Choose a CAD navigation preset or customize Orbit, Pan, and Zoom mouse controls. Changes apply immediately.
          </div>
        </div>
        <button
          type="button"
          onClick={resetNavigation}
          disabled={isDefault}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 10px',
            borderRadius: 6,
            border: `1px solid ${cssVar('border-strong')}`,
            background: cssVar('section-bg'),
            color: isDefault ? cssVar('text-faint') : cssVar('text'),
            fontSize: 12,
            cursor: isDefault ? 'default' : 'pointer',
            opacity: isDefault ? 0.55 : 1,
            flexShrink: 0,
          }}
        >
          <RotateCcw size={13} />
          Reset defaults
        </button>
      </div>

      {/* Orbit Style */}
      <div>
        <div style={sectionTitleStyle}>Orbit Style</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
          {(
            [
              {
                id: 'free',
                label: 'Free Orbit',
                desc: 'Full 360° trackball rotation in any direction',
              },
              {
                id: 'constrained',
                label: 'Constrained Orbit',
                desc: 'Turntable Z-up orbit that keeps the horizon level',
              },
            ] as const
          ).map((mode) => {
            const active = (nav.orbitMode ?? 'free') === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                aria-pressed={active}
                onClick={() => setNavigation({ orbitMode: mode.id })}
                style={{
                  textAlign: 'left',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: `1px solid ${active ? cssVar('accent-border-strong') : cssVar('border')}`,
                  background: active ? cssVar('accent-soft') : cssVar('section-bg'),
                  color: cssVar('text'),
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 3,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 600 }}>{mode.label}</div>
                <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.35 }}>{mode.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Presets */}
      <div>
        <div style={sectionTitleStyle}>Navigation Preset</div>
        <div style={cardGridStyle}>
          {NAVIGATION_PRESETS.map((preset) => {
            const active = nav.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyNavigationPreset(preset.id)}
                style={{
                  textAlign: 'left',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: `1.5px solid ${active ? cssVar('accent') : cssVar('border')}`,
                  background: active ? cssVar('accent-soft') : cssVar('section-bg'),
                  color: cssVar('text'),
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  transition: 'border-color 120ms ease, background 120ms ease',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: active ? cssVar('accent') : cssVar('text') }}>
                    {preset.label}
                  </span>
                  {active && (
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        padding: '1px 6px',
                        borderRadius: 99,
                        background: cssVar('accent'),
                        color: '#ffffff',
                      }}
                    >
                      Active
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.35 }}>
                  {preset.tagline}
                </div>
              </button>
            );
          })}
          {nav.preset === 'custom' && (
            <div
              style={{
                textAlign: 'left',
                padding: '10px 12px',
                borderRadius: 8,
                border: `1.5px solid ${cssVar('accent')}`,
                background: cssVar('accent-soft'),
                color: cssVar('text'),
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: cssVar('accent') }}>Custom</span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    padding: '1px 6px',
                    borderRadius: 99,
                    background: cssVar('accent'),
                    color: '#ffffff',
                  }}
                >
                  Active
                </span>
              </div>
              <div style={{ fontSize: 11, color: cssVar('text-muted'), lineHeight: 1.35 }}>
                Modified bindings below
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Reverse Zoom Direction */}
      <div>
        <div style={sectionTitleStyle}>Zoom Direction</div>
        <label
          style={{
            ...rowStyle,
            cursor: 'pointer',
            borderColor: nav.reverseZoom ? cssVar('accent-border') : cssVar('border'),
            background: nav.reverseZoom ? cssVar('accent-soft') : cssVar('section-bg'),
          }}
        >
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>Reverse Zoom Direction</div>
            <div style={{ fontSize: 11, color: cssVar('text-muted'), marginTop: 2 }}>
              {nav.reverseZoom
                ? 'Inverted: scroll up zooms out, scroll down zooms in.'
                : 'Standard: scroll up zooms in, scroll down zooms out.'}
            </div>
          </div>
          <input
            type="checkbox"
            checked={nav.reverseZoom}
            onChange={(e) => setNavigation({ reverseZoom: e.target.checked })}
            style={{ width: 16, height: 16, cursor: 'pointer', accentColor: cssVar('accent') }}
          />
        </label>
      </div>

      {/* Manual Mouse Bindings */}
      <div>
        <div style={sectionTitleStyle}>Mouse Controls</div>
        {conflicts.length > 0 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 8,
              padding: '8px 12px',
              marginBottom: 8,
              borderRadius: 8,
              border: '1px solid rgba(245, 158, 11, 0.45)',
              background: 'rgba(245, 158, 11, 0.12)',
              color: '#f59e0b',
              fontSize: 12,
              lineHeight: 1.4,
            }}
          >
            <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <strong>Duplicate binding:</strong>{' '}
              {conflicts.map((c) => `${bindingLabel(c.binding)} is assigned to ${c.actions.join(' & ')}`).join('; ')}.
              Orbit takes precedence over Pan and Drag Zoom until resolved.
            </div>
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={rowStyle}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Orbit (Primary)</div>
              <div style={{ fontSize: 11, color: cssVar('text-muted') }}>Rotate the camera around the model</div>
            </div>
            <select
              aria-label="Orbit Primary"
              value={nav.orbit}
              onChange={(e) => updateBinding('orbit', e.target.value as MouseNavBinding)}
              style={selectStyle}
            >
              {MOUSE_NAV_BINDING_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div style={rowStyle}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Orbit (Secondary)</div>
              <div style={{ fontSize: 11, color: cssVar('text-muted') }}>Optional alternate mouse combo for orbiting</div>
            </div>
            <select
              aria-label="Orbit Secondary"
              value={nav.orbitAlt}
              onChange={(e) => updateBinding('orbitAlt', e.target.value as MouseNavBinding)}
              style={selectStyle}
            >
              {MOUSE_NAV_BINDING_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div style={rowStyle}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Pan (Primary)</div>
              <div style={{ fontSize: 11, color: cssVar('text-muted') }}>Slide the camera parallel to the screen</div>
            </div>
            <select
              aria-label="Pan Primary"
              value={nav.pan}
              onChange={(e) => updateBinding('pan', e.target.value as MouseNavBinding)}
              style={selectStyle}
            >
              {MOUSE_NAV_BINDING_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div style={rowStyle}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Pan (Secondary)</div>
              <div style={{ fontSize: 11, color: cssVar('text-muted') }}>Optional alternate mouse combo for panning</div>
            </div>
            <select
              aria-label="Pan Secondary"
              value={nav.panAlt}
              onChange={(e) => updateBinding('panAlt', e.target.value as MouseNavBinding)}
              style={selectStyle}
            >
              {MOUSE_NAV_BINDING_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div style={rowStyle}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Drag Zoom (Optional)</div>
              <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
                Vertical mouse drag to zoom (scroll wheel always zooms)
              </div>
            </div>
            <select
              aria-label="Drag Zoom"
              value={nav.dragZoom}
              onChange={(e) => updateBinding('dragZoom', e.target.value as MouseNavBinding)}
              style={selectStyle}
            >
              {MOUSE_NAV_BINDING_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div style={{ fontSize: 11, color: cssVar('text-muted'), marginTop: 8, lineHeight: 1.45 }}>
          Plain Left-drag, Shift + Left-drag, and Ctrl + Left-drag stay reserved for selecting, marquee, and
          Swipe-to-Select so camera controls never conflict with modeling tools. Trackpad two-finger pan, pinch zoom,
          and Shift + two-finger orbit remain active on laptops.
        </div>
      </div>

      {/* Sensitivity Sliders */}
      <div>
        <div style={sectionTitleStyle}>Sensitivity</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {(
            [
              { key: 'zoomSpeed', label: 'Zoom Speed', val: nav.zoomSpeed },
              { key: 'orbitSpeed', label: 'Orbit Speed', val: nav.orbitSpeed },
              { key: 'panSpeed', label: 'Pan Speed', val: nav.panSpeed },
            ] as const
          ).map((item) => (
            <div key={item.key} style={rowStyle}>
              <div style={{ minWidth: 110, fontSize: 13, fontWeight: 600 }}>{item.label}</div>
              <input
                type="range"
                min={0.5}
                max={2.5}
                step={0.1}
                value={item.val}
                onChange={(e) => setNavigation({ [item.key]: parseFloat(e.target.value) })}
                style={{ flex: 1, cursor: 'pointer', accentColor: cssVar('accent') }}
              />
              <div
                style={{
                  width: 42,
                  textAlign: 'right',
                  fontSize: 12,
                  fontVariantNumeric: 'tabular-nums',
                  color: cssVar('text-muted'),
                }}
              >
                {item.val.toFixed(1)}×
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 3D SpaceMouse (WebHID) */}
      <div>
        <div style={sectionTitleStyle}>3D SpaceMouse (WebHID)</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={rowStyle}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Usb size={14} style={{ color: smConnected ? '#22c55e' : cssVar('text-muted') }} />
                <span>{smConnected ? smDeviceName || '3Dconnexion SpaceMouse' : '3Dconnexion SpaceMouse'}</span>
              </div>
              <div style={{ fontSize: 11, color: cssVar('text-muted'), marginTop: 2 }}>
                {!smSupported
                  ? 'Requires Chrome, Edge, or Opera (WebHID API).'
                  : smConnected
                    ? 'Connected · 6-DOF orbit, pan, zoom active (Button 1 = Fit View, Button 2 = Home).'
                    : 'Connect once to grant USB permission; reconnects automatically on future visits.'}
              </div>
            </div>
            {smSupported ? (
              smConnected ? (
                <button
                  type="button"
                  onClick={() => void smDisconnect()}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    border: `1px solid ${cssVar('border-strong')}`,
                    background: cssVar('bg-elevated'),
                    color: cssVar('text'),
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  Disconnect
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void smConnect()}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    border: `1px solid ${cssVar('accent-border-strong')}`,
                    background: cssVar('accent-soft'),
                    color: cssVar('accent'),
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    flexShrink: 0,
                  }}
                >
                  Connect SpaceMouse
                </button>
              )
            ) : null}
          </div>

          {smError ? (
            <div
              style={{
                padding: '8px 10px',
                borderRadius: 7,
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                color: cssVar('danger'),
                fontSize: 11.5,
              }}
            >
              {smError}
            </div>
          ) : null}

          <div style={rowStyle}>
            <div style={{ minWidth: 110, fontSize: 13, fontWeight: 600 }}>SpaceMouse Speed</div>
            <input
              type="range"
              min={0.3}
              max={3.0}
              step={0.1}
              value={nav.spaceMouseSpeed ?? 1.0}
              onChange={(e) => setNavigation({ spaceMouseSpeed: parseFloat(e.target.value) })}
              style={{ flex: 1, cursor: 'pointer', accentColor: cssVar('accent') }}
            />
            <div
              style={{
                width: 42,
                textAlign: 'right',
                fontSize: 12,
                fontVariantNumeric: 'tabular-nums',
                color: cssVar('text-muted'),
              }}
            >
              {(nav.spaceMouseSpeed ?? 1.0).toFixed(1)}×
            </div>
          </div>

          <label style={{ ...rowStyle, cursor: 'pointer' }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Invert SpaceMouse Axes (Camera Mode)</div>
              <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
                Off = Object mode (move the model with your hand) · On = Camera mode (fly the camera)
              </div>
            </div>
            <input
              type="checkbox"
              checked={Boolean(nav.spaceMouseInvert)}
              onChange={(e) => setNavigation({ spaceMouseInvert: e.target.checked })}
              style={{ width: 16, height: 16, cursor: 'pointer', accentColor: cssVar('accent') }}
            />
          </label>
        </div>
        <div style={{ fontSize: 11, color: cssVar('text-muted'), marginTop: 8, lineHeight: 1.45 }}>
          Tip: On Windows, if 3Dconnexion&apos;s 3DxWare driver locks the USB handle, pause or close 3DxWare so Chrome/Edge
          can read the SpaceMouse directly over WebHID.
        </div>
      </div>
    </div>
  );
}
