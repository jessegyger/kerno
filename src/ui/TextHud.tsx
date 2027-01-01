import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { bindDraggedInput } from './dragInput';
import { SKETCH_FONTS, fontById, type FontCategory, type FontDef } from '../sketch/fonts';
import { findActiveTextItem, useTextSession } from '../sketch/textSession';
import { useDocumentStore } from '../core/commands/store';
import { lengthMm, parameterContext } from '../core/expressions/parameters';
import { evaluateExpression } from '../core/expressions/evaluator';
import {
  hudAccent,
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
  HudStepBadge,
  HudStepLabelValue,
  HudSteps,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { cssVar } from './theme';
import {
  handleSelectAllFocus,
  handleSelectAllMouseDown,
  handleSelectAllMouseUp,
} from './dragInput';
import { LengthUnitLabel } from './UnitLabel';
import { useT, type I18nKey } from '../i18n';

const CATEGORY_ORDER: { key: FontCategory; labelKey: I18nKey }[] = [
  { key: 'handwriting', labelKey: 'hudB.text.cat.handwriting' },
  { key: 'sans', labelKey: 'hudB.text.cat.sans' },
  { key: 'serif', labelKey: 'hudB.text.cat.serif' },
  { key: 'display', labelKey: 'hudB.text.cat.display' },
  { key: 'mono', labelKey: 'hudB.text.cat.mono' },
];

const ORDERED_FONTS: FontDef[] = CATEGORY_ORDER.flatMap((cat) =>
  SKETCH_FONTS.filter((f) => f.category === cat.key),
);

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

const FONT_HOVER_DEBOUNCE_MS = 55;

function FontFamilyPicker({
  fontId,
  category,
  loading,
  isVertical,
  onPreview,
  onSelect,
}: {
  fontId: string;
  category: 'solid' | 'sketch';
  loading: boolean;
  isVertical: boolean;
  onPreview: (nextFontId: string) => void;
  onSelect: (nextFontId: string) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [menuRect, setMenuRect] = useState<{
    left: number;
    top: number;
    width: number;
    maxHeight: number;
    openUp: boolean;
  } | null>(null);

  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const committedFontRef = useRef(fontId);
  const hoverTimerRef = useRef<number | null>(null);
  const currentFont = useMemo(() => fontById(fontId), [fontId]);
  const accent = hudAccent(category);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const closeAndRevert = useCallback(() => {
    clearHoverTimer();
    const committed = committedFontRef.current;
    setOpen(false);
    setHoveredId(null);
    if (committed && committed !== fontId) {
      onPreview(committed);
    }
  }, [clearHoverTimer, fontId, onPreview]);

  const commitFont = useCallback(
    (nextId: string) => {
      clearHoverTimer();
      committedFontRef.current = nextId;
      setHoveredId(null);
      setOpen(false);
      onSelect(nextId);
    },
    [clearHoverTimer, onSelect],
  );

  const schedulePreview = useCallback(
    (nextId: string) => {
      clearHoverTimer();
      setHoveredId(nextId);
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null;
        onPreview(nextId);
      }, FONT_HOVER_DEBOUNCE_MS);
    },
    [clearHoverTimer, onPreview],
  );

  const cycleFont = useCallback(
    (delta: -1 | 1) => {
      clearHoverTimer();
      if (ORDERED_FONTS.length === 0) return;
      const idx = ORDERED_FONTS.findIndex((f) => f.id === fontId);
      const base = idx >= 0 ? idx : 0;
      const nextIdx = (base + delta + ORDERED_FONTS.length) % ORDERED_FONTS.length;
      const nextFont = ORDERED_FONTS[nextIdx];
      if (!nextFont) return;
      committedFontRef.current = nextFont.id;
      setHoveredId(null);
      onSelect(nextFont.id);
    },
    [clearHoverTimer, fontId, onSelect],
  );

  const updateMenuPosition = useCallback(() => {
    const el = rootRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const spaceBelow = vh - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const avail = Math.max(120, Math.min(264, openUp ? spaceAbove : spaceBelow));
    const width = Math.max(200, Math.min(vw - 16, Math.max(rect.width, 210)));
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const top = openUp ? rect.top - 4 : rect.bottom + 4;
    setMenuRect({ left, top, width, maxHeight: avail, openUp });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updateMenuPosition();
    const selectedBtn = optionRefs.current.get(committedFontRef.current);
    selectedBtn?.scrollIntoView({ block: 'nearest' });
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (rootRef.current?.contains(target) || menuRef.current?.contains(target))) return;
      closeAndRevert();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeAndRevert();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const curId = hoveredId ?? fontId;
        const idx = ORDERED_FONTS.findIndex((f) => f.id === curId);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = ((idx >= 0 ? idx : 0) + delta + ORDERED_FONTS.length) % ORDERED_FONTS.length;
        const next = ORDERED_FONTS[nextIdx];
        if (!next) return;
        schedulePreview(next.id);
        optionRefs.current.get(next.id)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        commitFont(hoveredId ?? fontId);
      }
    };
    const handleResize = () => updateMenuPosition();
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleResize, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleResize, true);
    };
  }, [open, hoveredId, fontId, closeAndRevert, commitFont, schedulePreview, updateMenuPosition]);

  useEffect(() => () => clearHoverTimer(), [clearHoverTimer]);

  const menuNode =
    open && menuRect && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={t('hudB.text.fontOptionsAria')}
            data-font-picker-menu="true"
            className="gcad-tool-hud-scroll"
            onPointerLeave={(e) => {
              if (e.pointerType === 'touch') return;
              schedulePreview(committedFontRef.current);
            }}
            style={{
              position: 'fixed',
              left: menuRect.left,
              top: menuRect.top,
              width: menuRect.width,
              maxHeight: menuRect.maxHeight,
              transform: menuRect.openUp ? 'translateY(-100%)' : undefined,
              overflowY: 'auto',
              zIndex: 10000,
              padding: 4,
              borderRadius: 8,
              border: `1px solid ${cssVar('border-strong')}`,
              background: cssVar('surface-solid'),
              boxShadow: '0 10px 28px rgba(0, 0, 0, 0.36)',
              boxSizing: 'border-box',
              scrollbarWidth: 'thin',
              scrollbarColor: `${cssVar('border-strong')} transparent`,
            }}
          >
            {CATEGORY_ORDER.map((cat) => {
              const fonts = SKETCH_FONTS.filter((f) => f.category === cat.key);
              if (fonts.length === 0) return null;
              const catLabel = t(cat.labelKey);
              return (
                <div key={cat.key} role="group" aria-label={catLabel}>
                  <div
                    style={{
                      padding: '4px 7px 2px',
                      fontSize: 9.5,
                      fontWeight: 700,
                      letterSpacing: '0.04em',
                      textTransform: 'uppercase',
                      color: cssVar('text-faint'),
                      userSelect: 'none',
                    }}
                  >
                    {catLabel}
                  </div>
                  {fonts.map((f) => {
                    const isSelected = committedFontRef.current === f.id;
                    const isActive = (hoveredId ?? fontId) === f.id;
                    return (
                      <button
                        key={f.id}
                        ref={(el) => {
                          if (el) optionRefs.current.set(f.id, el);
                          else optionRefs.current.delete(f.id);
                        }}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onMouseDown={(e) => e.preventDefault()}
                        onPointerEnter={(e) => {
                          if (e.pointerType === 'touch') return;
                          schedulePreview(f.id);
                        }}
                        onClick={() => commitFont(f.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          width: '100%',
                          padding: '6px 8px',
                          border: 'none',
                          borderRadius: 5,
                          background: isActive
                            ? `color-mix(in srgb, ${accent} 18%, transparent)`
                            : 'transparent',
                          color: isActive || isSelected ? cssVar('text') : cssVar('text-muted'),
                          fontSize: 12,
                          fontWeight: isSelected ? 600 : 400,
                          textAlign: 'left',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.family}</span>
                        {isSelected && (
                          <span style={{ color: accent, fontSize: 11, marginLeft: 8, flexShrink: 0 }}>✓</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>,
          document.body,
        )
      : null;

  return (
    <div
      ref={rootRef}
      style={{
        display: 'flex',
        alignItems: 'center',
        flex: isVertical ? 1 : '0 0 176px',
        width: isVertical ? undefined : 176,
        minWidth: 0,
        maxWidth: isVertical ? '100%' : 176,
        height: 28,
        background: focused && !open ? `color-mix(in srgb, ${accent} 10%, ${cssVar('chrome')})` : cssVar('chrome'),
        border: `1px solid ${open || focused ? accent : cssVar('border')}`,
        boxShadow: open || focused ? `0 0 0 2px color-mix(in srgb, ${accent} 26%, transparent)` : 'none',
        borderRadius: 6,
        paddingLeft: 7,
        paddingRight: 3,
        gap: 2,
        boxSizing: 'border-box',
        opacity: loading ? 0.72 : 1,
        transition: 'border-color 120ms ease, box-shadow 120ms ease, background 120ms ease',
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-label={t('hudB.text.fontFamilyAria')}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={t('hudB.text.fontFamilyTip')}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (open) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            e.stopPropagation();
            cycleFont(1);
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            cycleFont(-1);
          } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            committedFontRef.current = fontId;
            setHoveredId(fontId);
            setOpen(true);
          }
        }}
        onClick={() => {
          buttonRef.current?.focus();
          if (open) {
            closeAndRevert();
          } else {
            committedFontRef.current = fontId;
            setHoveredId(fontId);
            setOpen(true);
          }
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 4,
          flex: 1,
          minWidth: 0,
          height: '100%',
          padding: 0,
          border: 'none',
          outline: 'none',
          background: 'transparent',
          color: cssVar('text'),
          fontSize: 12,
          fontFamily: 'inherit',
          textAlign: 'left',
          cursor: 'pointer',
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {currentFont.family}
        </span>
        <span style={{ fontSize: 9, color: cssVar('text-muted'), flexShrink: 0, opacity: 0.8 }}>
          {open ? '▴' : '▾'}
        </span>
      </button>
      <span
        style={{
          ...nudgeColStyle,
          marginLeft: 1,
          paddingLeft: 3,
          borderLeft: `1px solid ${cssVar('border')}`,
          height: 20,
          justifyContent: 'center',
        }}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('hudB.text.prevFontAria')}
          title={t('hudB.text.prevFontTip')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            buttonRef.current?.focus();
            cycleFont(-1);
          }}
          style={nudgeBtnStyle}
        >
          ▲
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('hudB.text.nextFontAria')}
          title={t('hudB.text.nextFontTip')}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            buttonRef.current?.focus();
            cycleFont(1);
          }}
          style={nudgeBtnStyle}
        >
          ▼
        </button>
      </span>
      {menuNode}
    </div>
  );
}

export function TextHud() {
  const t = useT();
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
      toolId={isSolid ? 'solidText' : 'text'}
      title={isSolid ? t('hudB.text.solidTitle') : t('hudB.text.title')}
      onClose={cancel}
      closeLabel={isSolid ? t('hudB.text.cancelSolid') : t('hudB.text.cancelSketch')}
      closeTitle={t('hudB.text.cancelEsc')}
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
  applyStylePatch: (
    patch: {
      content?: string;
      fontId?: string;
      bold?: boolean;
      italic?: boolean;
      tracking?: number;
      angleDeg?: number;
      sizeMm?: number;
    },
    opts?: { preview?: boolean },
  ) => Promise<void>;
  setSizeMmText: (text: string) => void;
  setDepthText: (text: string) => void;
  setWrapMode: (mode: 'flat' | 'curved' | 'view' | 'plane') => void;
  aimViewFromCamera: () => void;
  clearSolidFace: () => void;
  redrawSolidBox: () => void;
  commitSolidText: () => void;
  close: () => void;
  nudgeHeight: (delta: number) => void;
  nudgeDepth: (delta: number) => void;
  heightStep: (shiftKey: boolean) => number;
  depthStep: (shiftKey: boolean) => number;
  spacingStep: (shiftKey: boolean) => number;
  depthRef: RefObject<HTMLInputElement | null>;
  commitHeight: (rawText?: string) => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const meshMode = useTextSession((s) => s.meshMode);
  const setMeshMode = useTextSession((s) => s.setMeshMode);
  const isWrappedMapping = wrapMode === 'flat' || wrapMode === 'curved';

  const solidStep1Active = !solidTarget;
  const solidStep2Active = solidTarget && !hasPlacedText;
  const solidStep2Label = hasPlacedText
    ? t('hudB.text.redrawBox')
    : wrapMode === 'view'
      ? t('hudB.text.dragView')
      : wrapMode === 'plane'
        ? t('hudB.text.dragPlane')
        : t('hudB.text.dragBox');

  const stepsControl = isSolid ? (
    <HudSteps ariaLabel={t('hudB.text.solidStepsAria')}>
      <span
        data-step-state={solidTarget ? 'done' : 'active'}
        style={hudStepSegmentStateStyle('solid', solidStep1Active, solidTarget, false, isVertical)}
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={solidTarget ? clearSolidFace : undefined}
          aria-pressed={solidStep1Active}
          aria-required={!solidTarget ? true : undefined}
          title={
            solidTarget
              ? t('hudB.text.step1Done')
              : t('hudB.text.step1Req')
          }
          style={{
            ...hudStepHitStateBtnStyle('solid', solidStep1Active, solidTarget),
            cursor: solidTarget ? 'pointer' : 'default',
          }}
        >
          <HudStepBadge step={1} active={solidStep1Active} done={solidTarget} />
          <HudStepLabelValue
            label="Face"
            value={solidTarget ? t('hudB.prim.face') : null}
            emptyText={t('hudB.text.pickFace')}
            isVertical={isVertical}
          />
        </button>
        {solidTarget ? (
          <button
            type="button"
            aria-label={t('hudB.text.clearTargetFace')}
            title={t('hudB.text.pickDifferentFace')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearSolidFace}
            style={stepClearBtnStyle}
          >
            ×
          </button>
        ) : null}
      </span>

      <span
        data-step-state={hasPlacedText ? 'done' : solidStep2Active ? 'active' : 'missing'}
        style={hudStepSegmentStateStyle('solid', solidStep2Active, hasPlacedText, true, isVertical)}
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={hasPlacedText ? redrawSolidBox : undefined}
          aria-pressed={solidStep2Active}
          aria-required={!hasPlacedText ? true : undefined}
          title={
            hasPlacedText
              ? t('hudB.text.step2Done')
              : wrapMode === 'view'
                ? t('hudB.text.step2ViewReq')
                : wrapMode === 'plane'
                  ? t('hudB.text.step2PlaneReq')
                  : t('hudB.text.step2WrapReq')
          }
          style={{
            ...hudStepHitStateBtnStyle('solid', solidStep2Active, hasPlacedText),
            cursor: hasPlacedText ? 'pointer' : 'default',
          }}
        >
          <HudStepBadge step={2} active={solidStep2Active} done={hasPlacedText} />
          <HudStepLabelValue
            label="Text Box"
            value={hasPlacedText ? solidStep2Label : null}
            emptyText={solidStep2Label}
            isVertical={isVertical}
          />
        </button>
        {hasPlacedText ? (
          <button
            type="button"
            aria-label={t('hudB.text.redrawBoxAria')}
            title={t('hudB.text.redrawBoxTip')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={redrawSolidBox}
            style={stepClearBtnStyle}
          >
            ×
          </button>
        ) : null}
      </span>
    </HudSteps>
  ) : !hasPlacedText ? (
    <HudSteps ariaLabel={t('hudB.text.sketchStepsAria')}>
      <span
        data-step-state="active"
        style={hudStepSegmentStateStyle('sketch', true, false, false, isVertical)}
      >
        <span
          aria-required="true"
          title={t('hudB.text.sketchStepReq')}
          style={{
            ...hudStepHitStateBtnStyle('sketch', true, false),
            cursor: 'default',
          }}
        >
          <HudStepBadge step={1} active done={false} />
          <span style={hudStepTextStyle}>{t('hudB.text.dragBoxOnSketch')}</span>
        </span>
      </span>
    </HudSteps>
  ) : null;

  const mappingGroup = (
    <HudSection title={t('hudB.text.mapping')} divided={false}>
      <HudPair gap={5} fullWidthInVertical>
        <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
          <HudSegmented connected ariaLabel={t('hudB.text.mappingAria')}>
            <button
              type="button"
              aria-pressed={isWrappedMapping}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                if (!isWrappedMapping) setWrapMode('curved');
              }}
              style={{
                ...adaptiveModeBtnStyle('solid', isWrappedMapping, layout),
                height: isVertical ? 28 : 26,
                padding: isVertical || isPhoneHorizontal ? '0 6px' : '0 8px',
                fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
              }}
              title={t('hudB.text.wrappedTip')}
            >
              {t('hudB.text.wrapped')}
            </button>
            <button
              type="button"
              aria-pressed={wrapMode === 'plane'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setWrapMode('plane')}
              style={{
                ...adaptiveModeBtnStyle('solid', wrapMode === 'plane', layout),
                height: isVertical ? 28 : 26,
                padding: isVertical || isPhoneHorizontal ? '0 6px' : '0 8px',
                fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
              }}
              title={t('hudB.text.planeTip')}
            >
              {t('hudB.prim.plane')}
            </button>
            <button
              type="button"
              aria-pressed={wrapMode === 'view'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setWrapMode('view')}
              style={{
                ...adaptiveModeBtnStyle('solid', wrapMode === 'view', layout),
                height: isVertical ? 28 : 26,
                padding: isVertical || isPhoneHorizontal ? '0 6px' : '0 8px',
                fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
              }}
              title={t('hudB.text.projectedTip')}
            >
              {t('hudB.text.projected')}
            </button>
          </HudSegmented>
        </div>
        {hasPlacedText && wrapMode === 'view' ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={aimViewFromCamera}
            style={{
              ...adaptiveModeBtnStyle('solid', false, layout),
              height: isVertical ? 28 : 26,
              padding: '0 8px',
              fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
              flex: '0 0 auto',
            }}
            title={t('hudB.text.reAimTip')}
          >
            {t('hudB.text.reAim')}
          </button>
        ) : null}
      </HudPair>
    </HudSection>
  );

  const canCommitSolid = solidTarget && solidOrLiveText;

  return (
    <>
      {stepsControl ? (
        isPhoneHorizontal ? (
          <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
            {stepsControl}
          </div>
        ) : (
          stepsControl
        )
      ) : null}

      <textarea
        rows={Math.min(3, Math.max(1, content.split('\n').length))}
        value={content}
        placeholder={t('hudB.text.placeholder')}
        aria-label={t('hudB.text.contentAria')}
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
        <FontFamilyPicker
          fontId={fontId}
          category={category}
          loading={loading}
          isVertical={isVertical}
          onPreview={(nextId) => void applyStylePatch({ fontId: nextId }, { preview: true })}
          onSelect={(nextId) => void applyStylePatch({ fontId: nextId })}
        />

        <button
          type="button"
          disabled={!hasBold}
          aria-pressed={hasBold ? bold : false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (hasBold) void applyStylePatch({ bold: !bold });
          }}
          style={{
            ...hudModeBtnStyle(category, hasBold && bold),
            width: 28,
            height: 28,
            minWidth: 28,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 700,
            padding: 0,
            flexShrink: 0,
            opacity: hasBold ? 1 : 0.3,
            cursor: hasBold ? 'pointer' : 'default',
          }}
          title={hasBold ? t('hudB.text.bold') : t('hudB.text.boldUnavailable')}
        >
          B
        </button>
        <button
          type="button"
          disabled={!hasItalic}
          aria-pressed={hasItalic ? italic : false}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (hasItalic) void applyStylePatch({ italic: !italic });
          }}
          style={{
            ...hudModeBtnStyle(category, hasItalic && italic),
            width: 28,
            height: 28,
            minWidth: 28,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontStyle: 'italic',
            padding: 0,
            flexShrink: 0,
            opacity: hasItalic ? 1 : 0.3,
            cursor: hasItalic ? 'pointer' : 'default',
          }}
          title={hasItalic ? t('hudB.text.italic') : t('hudB.text.italicUnavailable')}
        >
          I
        </button>
      </HudPair>

      {hasPlacedText ? (
        <>
          <HudField label={t('hudB.prim.height')} hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle(category, false, layout)}>
              {!isVertical && <span style={hudUnitStyle}>{t('hudB.text.heightShort')}</span>}
              <VariableOfferInput
                value={sizeMmText}
                aria-label={t('hudB.text.heightAria')}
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
                  aria-label={t('hudB.text.increaseSizeAria')}
                  title={t('hudB.text.increaseSizeTip')}
                  onClick={(e) => nudgeHeight(heightStep(e.shiftKey))}
                  style={nudgeBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  aria-label={t('hudB.text.decreaseSizeAria')}
                  title={t('hudB.text.decreaseSizeTip')}
                  onClick={(e) => nudgeHeight(-heightStep(e.shiftKey))}
                  style={nudgeBtnStyle}
                >
                  ▼
                </button>
              </span>
            </label>
          </HudField>

          {isSolid && (
            <HudField label={t('hudB.text.extrude')} title={t('hudB.text.extrudeTip')} hideLabelInHorizontal>
              <label style={adaptiveFieldBoxStyle('solid', false, layout)} title={t('hudB.text.extrudeTip')}>
                {!isVertical && <span style={hudUnitStyle}>{t('hudB.text.extrude')}</span>}
                <VariableOfferInput
                  ref={depthRef}
                  value={depthText}
                  aria-label={t('hudB.text.extrudeAria')}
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
                    aria-label={t('hudB.text.increaseExtrudeAria')}
                    title={t('hudB.text.increaseExtrudeTip')}
                    onClick={(e) => nudgeDepth(depthStep(e.shiftKey))}
                    style={nudgeBtnStyle}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    aria-label={t('hudB.text.decreaseExtrudeAria')}
                    title={t('hudB.text.decreaseExtrudeTip')}
                    onClick={(e) => nudgeDepth(-depthStep(e.shiftKey))}
                    style={nudgeBtnStyle}
                  >
                    ▼
                  </button>
                </span>
              </label>
            </HudField>
          )}

          <HudField label={t('hudB.pattern.spacing')} hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle(category, false, layout)}>
              {!isVertical && <span style={hudUnitStyle}>{t('hudB.text.spaceShort')}</span>}
              <input
                type="text"
                inputMode="decimal"
                value={String(tracking)}
                aria-label={t('hudB.text.letterSpacingAria')}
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
                  aria-label={t('hudB.text.increaseSpacingAria')}
                  title={t('hudB.text.increaseSpacingTip')}
                  onClick={(e) =>
                    void applyStylePatch({ tracking: Math.round((tracking + spacingStep(e.shiftKey)) * 100) / 100 })
                  }
                  style={nudgeBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  aria-label={t('hudB.text.decreaseSpacingAria')}
                  title={t('hudB.text.decreaseSpacingTip')}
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

          <HudField label={t('hudB.text.rotation')} hideLabelInHorizontal>
            <label style={adaptiveFieldBoxStyle(category, false, layout)}>
              {!isVertical && <span style={hudUnitStyle}>{t('hudB.text.rotShort')}</span>}
              <input
                type="text"
                inputMode="decimal"
                value={String(angleDeg)}
                aria-label={t('hudB.text.rotationAria')}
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
                  aria-label={t('hudB.text.rotateCcwAria')}
                  title={t('hudB.text.rotatePlusTip')}
                  onClick={(e) =>
                    void applyStylePatch({ angleDeg: Math.round((angleDeg + (e.shiftKey ? 5 : 15)) * 100) / 100 })
                  }
                  style={nudgeBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  aria-label={t('hudB.text.rotateCwAria')}
                  title={t('hudB.text.rotateMinusTip')}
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

          {isSolid ? mappingGroup : null}
        </>
      ) : (
        isSolid && solidTarget ? mappingGroup : null
      )}

      {isSolid ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
          {isWrappedMapping ? (
            <HudCheckbox
              checked={wrapMode === 'curved'}
              onChange={(on) => setWrapMode(on ? 'curved' : 'flat')}
              label={t('hudB.text.curvedLetters')}
              title={t('hudB.text.curvedLettersTip')}
            />
          ) : null}
          <HudCheckbox
            checked={!meshMode}
            onChange={(on) => setMeshMode(!on)}
            label={t('hudB.text.modeled')}
            title={t('hudB.text.modeledTip')}
          />
        </div>
      ) : null}

      {isSolid ? (
        <HudActions>
          <button
            type="button"
            disabled={!canCommitSolid}
            onClick={commitSolidText}
            title={
              !solidTarget
                ? t('hudB.text.pickSolidFaceFirst')
                : !solidOrLiveText
                  ? t('hudB.text.dragRectFirst')
                  : t('hudB.text.createSolidTip')
            }
            style={hudCommitBtnStyle('solid', !canCommitSolid)}
          >
            {t('common.ok')}
          </button>
        </HudActions>
      ) : (
        <HudActions>
          <button
            type="button"
            onClick={close}
            title={t('hudB.text.doneSketchTip')}
            style={hudCommitBtnStyle('sketch', false)}
          >
            {t('common.ok')}
          </button>
        </HudActions>
      )}
    </>
  );
}

const stepClearBtnStyle: CSSProperties = {
  height: '100%',
  padding: '0 6px 0 2px',
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  opacity: 0.7,
  font: 'inherit',
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
};
