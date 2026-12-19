import { useEffect, useRef, type CSSProperties, type RefObject } from 'react';
import { bindDraggedInput } from './dragInput';
import { SKETCH_FONTS, fontById, type FontCategory } from '../sketch/fonts';
import { findActiveTextItem, useTextSession } from '../sketch/textSession';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { evaluateExpression } from '../core/expressions/evaluator';
import {
  hudCancelBtnStyle,
  hudCommitBtnStyle,
  hudInputStyle,
  hudModeBtnStyle,
  hudUnitStyle,
} from './hudStyles';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudSection,
  HudSegmented,
  HudStatusPill,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { cssVar } from './theme';
import {
  handleSelectAllFocus,
  handleSelectAllMouseDown,
  handleSelectAllMouseUp,
} from './dragInput';
import { LengthUnitLabel } from './UnitLabel';

const CATEGORY_ORDER: { key: FontCategory; label: string }[] = [
  { key: 'handwriting', label: 'Cursive & Handwriting' },
  { key: 'sans', label: 'Sans Serif' },
  { key: 'serif', label: 'Serif' },
  { key: 'display', label: 'Display' },
  { key: 'mono', label: 'Monospace' },
];

const selectStyle: CSSProperties = {
  background: cssVar('chrome'),
  color: cssVar('text'),
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 6,
  padding: '4px 6px',
  fontSize: 12,
  maxWidth: 165,
};

const nudgeColStyle: CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  lineHeight: 1,
  marginLeft: 2,
  flexShrink: 0,
};

const nudgeBtnStyle: CSSProperties = {
  background: 'transparent',
  border: 'none',
  color: cssVar('text'),
  cursor: 'pointer',
  fontSize: 8,
  lineHeight: '9px',
  padding: '0 2px',
  opacity: 0.78,
};

export function TextHud() {
  const active = useTextSession((s) => s.active);
  const mode = useTextSession((s) => s.mode);
  const activeTextId = useTextSession((s) => s.activeTextId);
  const solidTarget = useTextSession((s) => s.solidTarget);
  const solidText = useTextSession((s) => s.solidText);
  const liveText = useTextSession((s) => s.liveText);
  const wrapMode = useTextSession((s) => s.wrapMode);
  const depthText = useTextSession((s) => s.depthText);
  const content = useTextSession((s) => s.content);
  const fontId = useTextSession((s) => s.fontId);
  const bold = useTextSession((s) => s.bold);
  const italic = useTextSession((s) => s.italic);
  const tracking = useTextSession((s) => s.tracking);
  const angleDeg = useTextSession((s) => s.angleDeg);
  const sizeMmText = useTextSession((s) => s.sizeMmText);
  const loading = useTextSession((s) => s.loading);
  const error = useTextSession((s) => s.error);

  const applyStylePatch = useTextSession((s) => s.applyStylePatch);
  const setSizeMmText = useTextSession((s) => s.setSizeMmText);
  const setDepthText = useTextSession((s) => s.setDepthText);
  const setWrapMode = useTextSession((s) => s.setWrapMode);
  const aimViewFromCamera = useTextSession((s) => s.aimViewFromCamera);
  const clearSolidFace = useTextSession((s) => s.clearSolidFace);
  const redrawSolidBox = useTextSession((s) => s.redrawSolidBox);
  const commitSolidText = useTextSession((s) => s.commitSolidText);
  const cancel = useTextSession((s) => s.cancel);
  const close = useTextSession((s) => s.close);

  const depthRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!active || mode !== 'solid') return;
    return bindDraggedInput('solid-text-depth', () => depthRef.current);
  }, [active, mode]);

  if (!active) return null;

  const isSolid = mode === 'solid';
  const hasPlacedText = isSolid ? Boolean(solidText || liveText) : Boolean(activeTextId);
  const category = isSolid ? 'solid' : 'sketch';
  const font = fontById(fontId);
  const hasBold = Boolean(font.files.bold || font.files.boldItalic);
  const hasItalic = Boolean(font.files.italic || font.files.boldItalic);

  const currentHeightMm = (): number => {
    const activeItem = findActiveTextItem(useTextSession.getState());
    if (activeItem) return activeItem.sizeMm;
    const parsed = Number(sizeMmText);
    return Number.isFinite(parsed) && parsed >= 0.5 ? parsed : 12;
  };

  const heightStep = (shiftKey: boolean): number => {
    const h = currentHeightMm();
    if (shiftKey) return h < 5 ? 0.05 : 0.1;
    return h < 5 ? 0.1 : h < 20 ? 0.5 : 1;
  };

  const depthStep = (shiftKey: boolean): number => {
    const d = Math.abs(currentDepthMm());
    if (shiftKey) return 0.01;
    return d < 2 ? 0.05 : d < 10 ? 0.1 : 0.5;
  };

  const spacingStep = (shiftKey: boolean): number => (shiftKey ? 0.01 : 0.05);

  const nudgeHeight = (delta: number) => {
    const next = Math.max(0.2, Math.round((currentHeightMm() + delta) * 100) / 100);
    setSizeMmText(String(next));
    void applyStylePatch({ sizeMm: next });
  };

  const currentDepthMm = (): number => {
    try {
      const ctx = parameterContext(useDocumentStore.getState().document);
      return lengthMm(depthText.trim() || '2', ctx);
    } catch {
      const parsed = Number(depthText);
      return Number.isFinite(parsed) ? parsed : 2;
    }
  };

  const nudgeDepth = (delta: number) => {
    let next = Math.round((currentDepthMm() + delta) * 100) / 100;
    if (Math.abs(next) < 1e-4) next = delta > 0 ? 0.05 : -0.05;
    setDepthText(String(next));
  };

  const commitHeight = (rawText = sizeMmText) => {
    try {
      const ctx = parameterContext(useDocumentStore.getState().document);
      const mm = lengthMm(rawText, ctx);
      if (mm >= 0.5) void applyStylePatch({ sizeMm: mm });
    } catch {
      // Ignore partial expressions while typing
    }
  };

  return (
    <ToolHudShell
      as="div"
      category={category}
      toolId="text"
      title={isSolid ? 'Solid Text' : 'Text'}
      onClose={cancel}
      closeLabel={isSolid ? 'Cancel solid text' : 'Cancel text tool'}
      closeTitle="Cancel (Esc)"
      error={error}
      verticalWidth={292}
    >
      <TextHudBody
        isSolid={isSolid}
        hasPlacedText={hasPlacedText}
        category={category}
        solidTarget={Boolean(solidTarget)}
        solidOrLiveText={Boolean(solidText || liveText)}
        wrapMode={wrapMode}
        depthText={depthText}
        content={content}
        fontId={fontId}
        bold={bold}
        italic={italic}
        hasBold={hasBold}
        hasItalic={hasItalic}
        tracking={tracking}
        angleDeg={angleDeg}
        sizeMmText={sizeMmText}
        loading={loading}
        applyStylePatch={applyStylePatch}
        setSizeMmText={setSizeMmText}
        setDepthText={setDepthText}
        setWrapMode={setWrapMode}
        aimViewFromCamera={aimViewFromCamera}
        clearSolidFace={clearSolidFace}
        redrawSolidBox={redrawSolidBox}
        commitSolidText={commitSolidText}
        cancel={cancel}
        close={close}
        nudgeHeight={nudgeHeight}
        nudgeDepth={nudgeDepth}
        heightStep={heightStep}
        depthStep={depthStep}
        spacingStep={spacingStep}
        depthRef={depthRef}
        commitHeight={commitHeight}
      />
    </ToolHudShell>
  );
}

function TextHudBody({
  isSolid,
  hasPlacedText,
  category,
  solidTarget,
  solidOrLiveText,
  wrapMode,
  depthText,
  content,
  fontId,
  bold,
  italic,
  hasBold,
  hasItalic,
  tracking,
  angleDeg,
  sizeMmText,
  loading,
  applyStylePatch,
  setSizeMmText,
  setDepthText,
  setWrapMode,
  aimViewFromCamera,
  clearSolidFace,
  redrawSolidBox,
  commitSolidText,
  cancel,
  close,
  nudgeHeight,
  nudgeDepth,
  heightStep,
  depthStep,
  spacingStep,
  depthRef,
  commitHeight,
}: {
  isSolid: boolean;
  hasPlacedText: boolean;
  category: 'solid' | 'sketch';
  solidTarget: boolean;
  solidOrLiveText: boolean;
  wrapMode: 'flat' | 'curved' | 'view' | 'plane';
  depthText: string;
  content: string;
  fontId: string;
  bold: boolean;
  italic: boolean;
  hasBold: boolean;
  hasItalic: boolean;
  tracking: number;
  angleDeg: number;
  sizeMmText: string;
  loading: boolean;
  applyStylePatch: (patch: {
    content?: string;
    fontId?: string;
    bold?: boolean;
    italic?: boolean;
    tracking?: number;
    angleDeg?: number;
    sizeMm?: number;
  }) => Promise<void>;
  setSizeMmText: (text: string) => void;
  setDepthText: (text: string) => void;
  setWrapMode: (mode: 'flat' | 'curved' | 'view' | 'plane') => void;
  aimViewFromCamera: () => void;
  clearSolidFace: () => void;
  redrawSolidBox: () => void;
  commitSolidText: () => void;
  cancel: () => void;
  close: () => void;
  nudgeHeight: (delta: number) => void;
  nudgeDepth: (delta: number) => void;
  heightStep: (shiftKey: boolean) => number;
  depthStep: (shiftKey: boolean) => number;
  spacingStep: (shiftKey: boolean) => number;
  depthRef: RefObject<HTMLInputElement | null>;
  commitHeight: (rawText?: string) => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const meshMode = useTextSession((s) => s.meshMode);
  const setMeshMode = useTextSession((s) => s.setMeshMode);
  const isWrappedMapping = wrapMode === 'flat' || wrapMode === 'curved';

  const mappingGroup = (
    <HudSection title="Mapping" divided={false}>
      <HudSegmented ariaLabel="Text mapping mode">
        <button
          type="button"
          aria-pressed={isWrappedMapping}
          onClick={() => {
            if (!isWrappedMapping) setWrapMode('curved');
          }}
          style={adaptiveModeBtnStyle('solid', isWrappedMapping, layout)}
          title="Wraps text around curved surfaces, box edges, angled faces, and corners"
        >
          Wrapped
        </button>
        <button
          type="button"
          aria-pressed={wrapMode === 'plane'}
          onClick={() => setWrapMode('plane')}
          style={adaptiveModeBtnStyle('solid', wrapMode === 'plane', layout)}
          title="Keeps text flat on the single picked face plane"
        >
          Plane
        </button>
        <button
          type="button"
          aria-pressed={wrapMode === 'view'}
          onClick={() => setWrapMode('view')}
          style={adaptiveModeBtnStyle('solid', wrapMode === 'view', layout)}
          title="Projects straight from the current view angle onto visible faces"
        >
          Projected
        </button>
        {hasPlacedText && wrapMode === 'view' && (
          <button
            type="button"
            onClick={aimViewFromCamera}
            style={adaptiveModeBtnStyle('solid', false, layout)}
            title="Re-aim projection to current camera angle"
          >
            Re-aim
          </button>
        )}
      </HudSegmented>
    </HudSection>
  );

  return (
    <>
      <textarea
        rows={Math.min(3, Math.max(1, content.split('\n').length))}
        value={content}
        placeholder="Text (Shift+Enter: line break)"
        aria-label="Text content"
        onChange={(e) => void applyStylePatch({ content: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            e.stopPropagation();
            if (isSolid) {
              if (solidTarget && solidOrLiveText) commitSolidText();
            } else {
              close();
            }
          }
        }}
        style={{
          ...hudInputStyle,
          width: isVertical ? '100%' : 165,
          minHeight: 26,
          lineHeight: '18px',
          resize: 'none',
          textAlign: 'left',
          padding: '4px 8px',
          background: cssVar('chrome'),
          border: `1px solid ${cssVar('border')}`,
          borderRadius: 6,
          fontFamily: 'inherit',
          boxSizing: 'border-box',
        }}
      />

      <HudPair fullWidthInVertical>
        <select
          value={fontId}
          aria-label="Font family"
          onChange={(e) => void applyStylePatch({ fontId: e.target.value })}
          style={{
            ...selectStyle,
            flex: isVertical ? 1 : undefined,
            minWidth: 0,
            maxWidth: isVertical ? '100%' : 165,
            opacity: loading ? 0.7 : 1,
          }}
        >
          {CATEGORY_ORDER.map((cat) => {
            const fonts = SKETCH_FONTS.filter((f) => f.category === cat.key);
            if (fonts.length === 0) return null;
            return (
              <optgroup key={cat.key} label={cat.label}>
                {fonts.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.family}
                  </option>
                ))}
              </optgroup>
            );
          })}
        </select>

        {hasBold && (
          <button
            type="button"
            onClick={() => void applyStylePatch({ bold: !bold })}
            style={{
              ...hudModeBtnStyle(category, bold),
              fontWeight: 700,
              padding: '4px 8px',
              flexShrink: 0,
            }}
            title="Bold"
          >
            B
          </button>
        )}
        {hasItalic && (
          <button
            type="button"
            onClick={() => void applyStylePatch({ italic: !italic })}
            style={{
              ...hudModeBtnStyle(category, italic),
              fontStyle: 'italic',
              padding: '4px 8px',
              flexShrink: 0,
            }}
            title="Italic"
          >
            I
          </button>
        )}
      </HudPair>

      {hasPlacedText ? (
        <>
          <HudField label="Height" hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle(category, false, layout)}>
              {!isVertical && <span style={hudUnitStyle}>H</span>}
              <VariableOfferInput
                value={sizeMmText}
                aria-label="Text height (mm)"
                onChange={(e) => {
                  const v = e.target.value;
                  setSizeMmText(v);
                  commitHeight(v);
                }}
                onBlur={() => commitHeight()}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    nudgeHeight(heightStep(e.shiftKey));
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    nudgeHeight(-heightStep(e.shiftKey));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    commitHeight();
                    if (isSolid && solidTarget && solidOrLiveText) {
                      commitSolidText();
                    }
                  }
                }}
                style={adaptiveInputStyle(layout, 68, sizeMmText)}
              />
              <LengthUnitLabel style={hudUnitStyle} />
              <span style={nudgeColStyle}>
                <button
                  type="button"
                  aria-label="Increase text size"
                  title="Increase size (auto-scaled step, Shift for finer)"
                  onClick={(e) => nudgeHeight(heightStep(e.shiftKey))}
                  style={nudgeBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  aria-label="Decrease text size"
                  title="Decrease size (auto-scaled step, Shift for finer)"
                  onClick={(e) => nudgeHeight(-heightStep(e.shiftKey))}
                  style={nudgeBtnStyle}
                >
                  ▼
                </button>
              </span>
            </label>
          </HudField>

          {isSolid && (
            <HudField label="Extrude" title="Positive = outward emboss, Negative = cut" hideLabelInHorizontal>
              <label style={adaptiveFieldBoxStyle('solid', false, layout)} title="Positive = outward emboss, Negative = cut">
                {!isVertical && <span style={hudUnitStyle}>Extrude</span>}
                <VariableOfferInput
                  ref={depthRef}
                  value={depthText}
                  aria-label="Extrude depth (mm)"
                  onChange={(e) => setDepthText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      nudgeDepth(depthStep(e.shiftKey));
                    } else if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      nudgeDepth(-depthStep(e.shiftKey));
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      commitSolidText();
                    }
                  }}
                  style={adaptiveInputStyle(layout, 68, depthText)}
                />
                <LengthUnitLabel style={hudUnitStyle} />
                <span style={nudgeColStyle}>
                  <button
                    type="button"
                    aria-label="Increase extrude depth"
                    title="Increase extrude (auto-scaled step, Shift +0.01)"
                    onClick={(e) => nudgeDepth(depthStep(e.shiftKey))}
                    style={nudgeBtnStyle}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    aria-label="Decrease extrude depth"
                    title="Decrease extrude (auto-scaled step, Shift -0.01)"
                    onClick={(e) => nudgeDepth(-depthStep(e.shiftKey))}
                    style={nudgeBtnStyle}
                  >
                    ▼
                  </button>
                </span>
              </label>
            </HudField>
          )}

          <HudField label="Spacing" hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle(category, false, layout)}>
              {!isVertical && <span style={hudUnitStyle}>Space</span>}
              <input
                type="text"
                inputMode="decimal"
                value={String(tracking)}
                aria-label="Letter spacing (mm)"
                onMouseDown={(e) => handleSelectAllMouseDown(e.currentTarget)}
                onFocus={(e) => handleSelectAllFocus(e.currentTarget)}
                onMouseUp={(e) => handleSelectAllMouseUp(e.currentTarget, () => e.preventDefault())}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (e.target.value.trim() !== '' && Number.isFinite(v)) {
                    void applyStylePatch({ tracking: v });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    void applyStylePatch({ tracking: Math.round((tracking + spacingStep(e.shiftKey)) * 100) / 100 });
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    void applyStylePatch({ tracking: Math.round((tracking - spacingStep(e.shiftKey)) * 100) / 100 });
                  } else if (e.key === 'Enter' && isSolid && solidTarget && solidOrLiveText) {
                    e.preventDefault();
                    commitSolidText();
                  }
                }}
                style={adaptiveInputStyle(layout, 46, String(tracking))}
              />
              <LengthUnitLabel style={hudUnitStyle} />
              <span style={nudgeColStyle}>
                <button
                  type="button"
                  aria-label="Increase letter spacing"
                  title="Increase spacing (+0.05 mm, Shift +0.01)"
                  onClick={(e) =>
                    void applyStylePatch({ tracking: Math.round((tracking + spacingStep(e.shiftKey)) * 100) / 100 })
                  }
                  style={nudgeBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  aria-label="Decrease letter spacing"
                  title="Decrease spacing (-0.05 mm, Shift -0.01)"
                  onClick={(e) =>
                    void applyStylePatch({ tracking: Math.round((tracking - spacingStep(e.shiftKey)) * 100) / 100 })
                  }
                  style={nudgeBtnStyle}
                >
                  ▼
                </button>
              </span>
            </label>
          </HudField>

          <HudField label="Rotation" hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle(category, false, layout)}>
              {!isVertical && <span style={hudUnitStyle}>Rot</span>}
              <input
                type="text"
                inputMode="decimal"
                value={String(angleDeg)}
                aria-label="Text rotation (deg)"
                onMouseDown={(e) => handleSelectAllMouseDown(e.currentTarget)}
                onFocus={(e) => handleSelectAllFocus(e.currentTarget)}
                onMouseUp={(e) => handleSelectAllMouseUp(e.currentTarget, () => e.preventDefault())}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  const v = Number(raw);
                  if (raw !== '' && raw !== '-' && Number.isFinite(v)) {
                    try {
                      const ctx = parameterContext(useDocumentStore.getState().document);
                      void evaluateExpression(String(v), ctx);
                      void applyStylePatch({ angleDeg: v });
                    } catch {
                      // ignore
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    void applyStylePatch({ angleDeg: Math.round((angleDeg + (e.shiftKey ? 5 : 15)) * 100) / 100 });
                  } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    void applyStylePatch({ angleDeg: Math.round((angleDeg - (e.shiftKey ? 5 : 15)) * 100) / 100 });
                  } else if (e.key === 'Enter' && isSolid && solidTarget && solidOrLiveText) {
                    e.preventDefault();
                    commitSolidText();
                  }
                }}
                style={adaptiveInputStyle(layout, 46, String(angleDeg))}
              />
              <span style={hudUnitStyle}>°</span>
              <span style={nudgeColStyle}>
                <button
                  type="button"
                  aria-label="Rotate counterclockwise"
                  title="Rotate +15° (Shift +5°)"
                  onClick={(e) =>
                    void applyStylePatch({ angleDeg: Math.round((angleDeg + (e.shiftKey ? 5 : 15)) * 100) / 100 })
                  }
                  style={nudgeBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  aria-label="Rotate clockwise"
                  title="Rotate -15° (Shift -5°)"
                  onClick={(e) =>
                    void applyStylePatch({ angleDeg: Math.round((angleDeg - (e.shiftKey ? 5 : 15)) * 100) / 100 })
                  }
                  style={nudgeBtnStyle}
                >
                  ▼
                </button>
              </span>
            </label>
          </HudField>

          {isSolid ? (
            <>
              {mappingGroup}
              <HudPair>
                <button
                  type="button"
                  onClick={redrawSolidBox}
                  style={{ ...hudCancelBtnStyle, ...(isVertical ? { flex: 1 } : null) }}
                >
                  Redraw
                </button>
                <button
                  type="button"
                  onClick={clearSolidFace}
                  style={{ ...hudCancelBtnStyle, ...(isVertical ? { flex: 1 } : null) }}
                >
                  Face
                </button>
              </HudPair>
            </>
          ) : null}
        </>
      ) : (
        <>
          {isSolid && solidTarget && mappingGroup}
          <HudStatusPill category={category}>
            <span style={{ fontSize: 12, color: cssVar('text-muted') }}>
              {isSolid
                ? solidTarget
                  ? wrapMode === 'view'
                    ? 'Drag a rectangle in this view to project onto the body'
                    : wrapMode === 'plane'
                      ? 'Drag a rectangle on the plane'
                      : 'Drag a rectangle on the body (wraps around edges & curves)'
                  : 'Click a solid face to start'
                : 'Drag a box or click two corners on the sketch'}
            </span>
          </HudStatusPill>
        </>
      )}

      {isSolid ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
          {isWrappedMapping ? (
            <HudCheckbox
              checked={wrapMode === 'curved'}
              onChange={(on) => setWrapMode(on ? 'curved' : 'flat')}
              label="Curved letters"
              title="Bend every letter stroke and top surface to match smooth curves"
            />
          ) : null}
          <HudCheckbox
            checked={!meshMode}
            onChange={(on) => setMeshMode(!on)}
            label="Modeled"
            title="Build full NURBS B-Rep modeled text instead of fast watertight mesh text"
          />
        </div>
      ) : null}

      {isSolid ? (
        <HudActions>
          <button
            type="button"
            onClick={cancel}
            style={hudCancelBtnStyle}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!solidTarget || !solidOrLiveText}
            onClick={commitSolidText}
            style={hudCommitBtnStyle('solid', !solidTarget || !solidOrLiveText)}
          >
            OK
          </button>
        </HudActions>
      ) : (
        <HudActions>
          <button
            type="button"
            onClick={cancel}
            style={hudCancelBtnStyle}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={close}
            style={hudCommitBtnStyle('sketch', false)}
          >
            OK
          </button>
        </HudActions>
      )}
    </>
  );
}
