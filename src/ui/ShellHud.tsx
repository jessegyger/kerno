import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { parameterContext, userLengthMm } from '../core/expressions/parameters';
import { formatLengthNumber } from '../core/expressions/units';
import { useShellStore } from '../solid/shellSession';
import { useKernelStore } from '../kernel/client';
import { formatCountRatio, resolveToolPrintContext, wallsToMm } from '../print/printToolMath';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudPair,
  HudSection,
  HudStepBadge,
  HudSteps,
  HudTabs,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel, useDisplayLengthUnit } from './UnitLabel';
import { useT } from '../i18n';

/** Shell uses the unified draggable ToolHudShell layout. */
export function ShellHud() {
  const t = useT();
  const active = useShellStore((s) => s.active);
  const thickness = useShellStore((s) => s.thickness);
  const thicknessTyped = useShellStore((s) => s.thicknessTyped);
  const target = useShellStore((s) => s.target);
  const bodyId = useShellStore((s) => s.bodyId);
  const openings = useShellStore((s) => s.openings);
  const error = useShellStore((s) => s.error);
  const doc = useDocumentStore((s) => s.document);
  const unit = useDisplayLengthUnit();
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const setTarget = useShellStore((s) => s.setTarget);
  const setThickness = useShellStore((s) => s.setThickness);
  const wallSnap = useShellStore((s) => s.wallSnap);
  const setWallSnap = useShellStore((s) => s.setWallSnap);
  const clearOpenings = useShellStore((s) => s.clearOpenings);
  const commit = useShellStore((s) => s.commit);
  const close = useShellStore((s) => s.close);

  const thicknessRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState(false);
  const shown = error || previewError;

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('shell-thickness', () => thicknessRef.current);
  }, [active]);

  useLayoutEffect(() => {
    const hasSelection = target !== null || openings.length > 0;
    if (!active || thicknessTyped || !hasSelection) return;
    autoFocusSelect(thicknessRef.current);
  }, [active, thickness, thicknessTyped, target, openings.length]);

  const thicknessMm = useMemo(() => {
    if (!active || !thickness.trim()) return 0;
    try {
      const val = userLengthMm(thickness, parameterContext(doc));
      return Number.isFinite(val) ? val : 0;
    } catch {
      return 0;
    }
  }, [active, thickness, doc]);

  const printCtx = useMemo(() => {
    if (!active) return null;
    const effectiveBodyId = openings[0]?.bodyId ?? bodyId ?? null;
    return resolveToolPrintContext(doc, effectiveBodyId);
  }, [active, doc, openings, bodyId]);

  if (!active) return null;

  const targetTabs = [
    { id: 'face', label: t('hud.common.face'), title: t('hud.shell.tabFaceTitle') },
    { id: 'body', label: t('hud.common.body'), title: t('hud.shell.tabBodyTitle') },
  ] as const;

  return (
    <ToolHudShell
      category="solid"
      toolId="shell"
      title={t('hud.shell.title')}
      phoneHeaderSlot={
        <HudTabs
          ariaLabel={t('hud.shell.targetAria')}
          activeId={target}
          onChange={(id) => setTarget(id as 'face' | 'body')}
          tabs={targetTabs}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.shell.cancel')}
      error={shown}
    >
      <ShellHudBody
        target={target}
        hasBody={Boolean(bodyId)}
        openingsCount={openings.length}
        thickness={thickness}
        thicknessMm={thicknessMm}
        lineWidthMm={printCtx?.lineWidthMm ?? null}
        wallSnap={wallSnap}
        onToggleWallSnap={() => {
          const next = !wallSnap;
          setWallSnap(next);
          if (next && printCtx && printCtx.lineWidthMm > 0 && thicknessMm > 1e-4) {
            const walls = Math.max(1, Math.round(thicknessMm / printCtx.lineWidthMm));
            setThickness(formatLengthNumber(wallsToMm(walls, printCtx.lineWidthMm), unit, 3), 'type');
          }
        }}
        unit={unit}
        hot={hot}
        thicknessRef={thicknessRef}
        setHot={setHot}
        setTarget={setTarget}
        setThickness={setThickness}
        clearOpenings={clearOpenings}
      />
    </ToolHudShell>
  );
}

function ShellHudBody({
  target,
  hasBody,
  openingsCount,
  thickness,
  thicknessMm,
  lineWidthMm,
  wallSnap,
  onToggleWallSnap,
  unit,
  hot,
  thicknessRef,
  setHot,
  setTarget,
  setThickness,
  clearOpenings,
}: {
  target: 'face' | 'body';
  hasBody: boolean;
  openingsCount: number;
  thickness: string;
  thicknessMm: number;
  lineWidthMm: number | null;
  wallSnap: boolean;
  onToggleWallSnap: () => void;
  unit: 'mm' | 'cm' | 'in';
  hot: boolean;
  thicknessRef: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: boolean) => void;
  setTarget: (target: 'face' | 'body') => void;
  setThickness: (value: string, source: 'type' | 'drag') => void;
  clearOpenings: () => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const [wallsHot, setWallsHot] = useState(false);
  const [wallsDraft, setWallsDraft] = useState<string | null>(null);
  const displayWalls =
    wallsDraft !== null
      ? wallsDraft
      : lineWidthMm && lineWidthMm > 0
        ? formatCountRatio(thicknessMm / lineWidthMm)
        : '';

  const applyWallCount = (rawWalls: number) => {
    if (!lineWidthMm || lineWidthMm <= 0 || !Number.isFinite(rawWalls) || rawWalls <= 0) return;
    const mm = wallsToMm(rawWalls, lineWidthMm);
    setThickness(formatLengthNumber(mm, unit, 3), 'type');
  };

  const stepWalls = (delta: number) => {
    if (!lineWidthMm || lineWidthMm <= 0) return;
    const current = thicknessMm / lineWidthMm;
    const base =
      Math.abs(current - Math.round(current)) < 0.01
        ? Math.round(current)
        : delta > 0
          ? Math.floor(current)
          : Math.ceil(current);
    const next = Math.max(1, base + delta);
    setWallsDraft(null);
    applyWallCount(next);
  };

  const stepDone = target === 'body' ? hasBody : openingsCount > 0;
  const stepText =
    target === 'body'
      ? hasBody
        ? t('hud.shell.closedShell')
        : t('hud.shell.selectBody')
      : openingsCount === 0
        ? t('hud.shell.clickFacesToOpen')
        : openingsCount === 1
          ? t('hud.shell.openFaceOne', { count: openingsCount })
          : t('hud.shell.openFaceMany', { count: openingsCount });
  const canCommit = target === 'face' ? openingsCount > 0 && hasBody : hasBody;

  const selectionRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={t('hud.shell.selectionStepAria')}>
        <span
          data-step-state={stepDone ? 'done' : 'active'}
          style={hudStepSegmentStateStyle('solid', !stepDone, stepDone, false, isVertical)}
        >
          <span
            aria-required={!stepDone ? true : undefined}
            style={{
              ...hudStepHitStateBtnStyle('solid', !stepDone, stepDone),
              cursor: 'default',
            }}
            title={
              target === 'body'
                ? hasBody
                  ? t('hud.shell.bodySelectedTitle')
                  : t('hud.shell.bodyReqTitle')
                : openingsCount > 0
                  ? openingsCount === 1
                    ? t('hud.shell.openingSelectedOne', { count: openingsCount })
                    : t('hud.shell.openingSelectedMany', { count: openingsCount })
                  : t('hud.shell.openingReqTitle')
            }
          >
            <HudStepBadge step={1} active={!stepDone} done={stepDone} />
            <span style={hudStepTextStyle}>{stepText}</span>
          </span>
          {target === 'face' && openingsCount > 0 ? (
            <button
              type="button"
              aria-label={t('hud.shell.clearOpenings')}
              title={t('hud.shell.clearOpenings')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearOpenings();
              }}
              style={clearBtn}
            >
              ×
            </button>
          ) : null}
        </span>
      </HudSteps>
    </div>
  );

  const commitTitle = canCommit
    ? t('hud.shell.applyEnter')
    : target === 'face' && openingsCount === 0
      ? t('hud.shell.selectOpenFaceFirst')
      : t('hud.shell.selectBodyFirst');

  const targetTabs = [
    { id: 'face', label: t('hud.common.face'), title: t('hud.shell.tabFaceTitle') },
    { id: 'body', label: t('hud.common.body'), title: t('hud.shell.tabBodyTitle') },
  ] as const;

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel={t('hud.shell.targetAria')}
          activeId={target}
          onChange={(id) => setTarget(id as 'face' | 'body')}
          tabs={targetTabs}
        />
      )}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {selectionRow}
        </div>
      ) : (
        selectionRow
      )}

      <HudSection title={t('hud.shell.thickness')} divided={isVertical}>
        <HudField label={t('hud.shell.thickness')} hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', hot, layout)}>
            <VariableOfferInput
              ref={thicknessRef}
              value={thickness.replace(/mm$/i, '')}
              placeholder="2"
              aria-label={t('hud.shell.thicknessAria')}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setHot(true)}
              onBlur={() => setHot(false)}
              onChange={(event) => setThickness(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 52, thickness.replace(/mm$/i, ''))}
            />
            <LengthUnitLabel style={hudUnitStyle} />
          </label>
        </HudField>

        {lineWidthMm !== null ? (
          <HudField label={t('hud.shell.walls')} hideLabelInHorizontal>
            <HudPair>
              <label
                style={{ ...adaptiveFieldBoxStyle('solid', wallsHot, layout), gap: 2, paddingRight: 3 }}
                title={t('hud.shell.wallsTitle', { lineWidth: lineWidthMm })}
              >
                <input
                  type="text"
                  inputMode="decimal"
                  value={displayWalls}
                  placeholder="3"
                  aria-label={t('hud.shell.wallsAria')}
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={(e) => {
                    setWallsHot(true);
                    setWallsDraft(formatCountRatio(thicknessMm / lineWidthMm));
                    e.currentTarget.select();
                  }}
                  onBlur={() => {
                    setWallsHot(false);
                    setWallsDraft(null);
                  }}
                  onChange={(event) => {
                    const txt = event.target.value;
                    setWallsDraft(txt);
                    const trimmed = txt.trim();
                    if (!trimmed || trimmed === '.') return;
                    const parsed = Number(trimmed);
                    if (Number.isFinite(parsed) && parsed > 0) {
                      applyWallCount(parsed);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowUp') {
                      event.preventDefault();
                      stepWalls(1);
                    } else if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      stepWalls(-1);
                    }
                  }}
                  style={adaptiveInputStyle(layout, 40, displayWalls)}
                />
                <span style={hudUnitStyle} title={t('hud.shell.perWallTitle', { lineWidth: lineWidthMm })}>
                  W
                </span>
                <span style={wallStepperColStyle}>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t('hud.shell.incWallsAria')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => stepWalls(1)}
                    style={wallStepperBtnStyle}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t('hud.shell.decWallsAria')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => stepWalls(-1)}
                    style={wallStepperBtnStyle}
                  >
                    ▼
                  </button>
                </span>
              </label>
              <button
                type="button"
                aria-pressed={wallSnap}
                onMouseDown={(e) => e.preventDefault()}
                onClick={onToggleWallSnap}
                style={{
                  ...hudModeBtnStyle('solid', wallSnap),
                  height: isVertical ? 30 : 26,
                  flexShrink: 0,
                }}
                title={t('hud.shell.snapWallsTitle', { lineWidth: lineWidthMm })}
              >
                {t('hud.common.snap')}
              </button>
            </HudPair>
          </HudField>
        ) : null}
      </HudSection>

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={{ ...hudCommitBtnStyle('solid', !canCommit), height: 26, padding: '0 11px' }}
          title={commitTitle}
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const clearBtn: React.CSSProperties = {
  marginLeft: 6,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  opacity: 0.7,
  font: 'inherit',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  cursor: 'pointer',
  flexShrink: 0,
};

const wallStepperColStyle: React.CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  gap: 1,
  flexShrink: 0,
  marginLeft: 2,
};

const wallStepperBtnStyle: React.CSSProperties = {
  width: 14,
  height: 11,
  padding: 0,
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 3,
  background: cssVar('section-bg'),
  color: cssVar('text-muted'),
  fontSize: 7,
  lineHeight: 1,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};
