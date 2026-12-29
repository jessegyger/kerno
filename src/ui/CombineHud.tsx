import React, { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import type { CombineOperation } from '../solid/combine';
import { useCombineStore } from '../solid/combineSession';
import { browserBodyRows } from './browserBodies';
import { profileMaterials } from '../print/printProfiles';
import { resolveToolPrintContext } from '../print/printToolMath';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudSection,
  HudSegmented,
  HudStepBadge,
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
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';
import { t as translate, useT } from '../i18n';

export function combineTargetChipLabel(targetId: string | null, targetName?: string): string {
  if (!targetId) return translate('hud.combine.targetEmpty');
  return targetName ? translate('hud.combine.targetNamed', { name: targetName }) : translate('hud.combine.targetOne');
}

export function CombineHud() {
  const t = useT();
  const active = useCombineStore((s) => s.active);
  const committing = useCombineStore((s) => s.committing);
  const pick = useCombineStore((s) => s.pick);
  const operation = useCombineStore((s) => s.operation);
  const targetBodies = useCombineStore((s) => s.targetBodies);
  const toolBodies = useCombineStore((s) => s.toolBodies);
  const keepTools = useCombineStore((s) => s.keepTools);
  const clearanceEnabled = useCombineStore((s) => s.clearanceEnabled);
  const clearance = useCombineStore((s) => s.clearance);
  const clearanceScope = useCombineStore((s) => s.clearanceScope);
  const clearanceFaces = useCombineStore((s) => s.clearanceFaces);
  const error = useCombineStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);
  const previewBusy = useKernelStore((s) => s.previewBusy);
  const bodies = useDocumentStore((s) => s.document.bodies);
  const doc = useDocumentStore((s) => s.document);
  const solids = useKernelStore((s) => s.solids);
  const generation = useKernelStore((s) => s.generation);

  const setPick = useCombineStore((s) => s.setPick);
  const setOperation = useCombineStore((s) => s.setOperation);
  const setKeepTools = useCombineStore((s) => s.setKeepTools);
  const setClearanceEnabled = useCombineStore((s) => s.setClearanceEnabled);
  const setClearance = useCombineStore((s) => s.setClearance);
  const stepClearance = useCombineStore((s) => s.stepClearance);
  const setClearanceScope = useCombineStore((s) => s.setClearanceScope);
  const clearClearanceFaces = useCombineStore((s) => s.clearClearanceFaces);
  const clearTargets = useCombineStore((s) => s.clearTargets);
  const clearTools = useCombineStore((s) => s.clearTools);
  const commit = useCombineStore((s) => s.commit);
  const close = useCombineStore((s) => s.close);

  const [clearanceHot, setClearanceHot] = useState(false);
  const [copiedError, setCopiedError] = useState(false);

  if (!active) return null;

  const targetId = targetBodies[0] ?? null;
  const printCtx = resolveToolPrintContext(doc, targetId);
  const targetName = targetId
    ? browserBodyRows(bodies, solids, generation).find((b) => b.id === targetId)?.name
    : undefined;
  const targetLabel = targetId ? combineTargetChipLabel(targetId, targetName) : t('hud.combine.selectTarget');
  const canCommit = targetBodies.length > 0 && toolBodies.length > 0;
  const displayError = error ?? previewError;

  const copyBtn = displayError ? (
    <button
      type="button"
      aria-label={copiedError ? t('hud.combine.copiedErrorAria') : t('hud.combine.copyErrorAria')}
      title={copiedError ? t('common.copied') : t('hud.combine.copyErrorTitle')}
      onMouseDown={(event) => event.preventDefault()}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(displayError);
          setCopiedError(true);
          window.setTimeout(() => setCopiedError(false), 1200);
        } catch {
          setCopiedError(false);
        }
      }}
      style={copyErrorBtnStyle}
    >
      {copiedError ? <Check size={12} strokeWidth={2.2} /> : <Copy size={12} strokeWidth={2} />}
    </button>
  ) : null;

  return (
    <ToolHudShell
      category="solid"
      toolId="combine"
      title={t('hud.combine.title')}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.combine.cancel')}
      error={displayError}
      errorActions={copyBtn}
    >
      <CombineHudBody
        pick={pick}
        targetLabel={targetLabel}
        targetCount={targetBodies.length}
        toolCount={toolBodies.length}
        operation={operation}
        keepTools={keepTools}
        clearanceEnabled={clearanceEnabled}
        clearance={clearance}
        clearanceScope={clearanceScope}
        clearanceFacesCount={clearanceFaces.length}
        clearanceHot={clearanceHot}
        printProfile={printCtx?.profile ?? null}
        previewBusy={previewBusy}
        committing={committing}
        canCommit={canCommit}
        setPick={setPick}
        setOperation={setOperation}
        setKeepTools={setKeepTools}
        setClearanceEnabled={setClearanceEnabled}
        setClearance={setClearance}
        stepClearance={stepClearance}
        setClearanceScope={setClearanceScope}
        clearClearanceFaces={clearClearanceFaces}
        clearTargets={clearTargets}
        clearTools={clearTools}
        setClearanceHot={setClearanceHot}
      />
    </ToolHudShell>
  );
}

function CombineHudBody({
  pick,
  targetLabel,
  targetCount,
  toolCount,
  operation,
  keepTools,
  clearanceEnabled,
  clearance,
  clearanceScope,
  clearanceFacesCount,
  clearanceHot,
  printProfile,
  previewBusy,
  committing,
  canCommit,
  setPick,
  setOperation,
  setKeepTools,
  setClearanceEnabled,
  setClearance,
  stepClearance,
  setClearanceScope,
  clearClearanceFaces,
  clearTargets,
  clearTools,
  setClearanceHot,
}: {
  pick: 'target' | 'tool' | 'clearanceFaces';
  targetLabel: string;
  targetCount: number;
  toolCount: number;
  operation: CombineOperation;
  keepTools: boolean;
  clearanceEnabled: boolean;
  clearance: string;
  clearanceScope: 'all' | 'faces';
  clearanceFacesCount: number;
  clearanceHot: boolean;
  printProfile: NonNullable<ReturnType<typeof resolveToolPrintContext>>['profile'] | null;
  previewBusy: boolean;
  committing: boolean;
  canCommit: boolean;
  setPick: (pick: 'target' | 'tool' | 'clearanceFaces') => void;
  setOperation: (op: CombineOperation) => void;
  setKeepTools: (keep: boolean) => void;
  setClearanceEnabled: (enabled: boolean) => void;
  setClearance: (val: string) => void;
  stepClearance: (delta: number) => void;
  setClearanceScope: (scope: 'all' | 'faces') => void;
  clearClearanceFaces: () => void;
  clearTargets: () => void;
  clearTools: () => void;
  setClearanceHot: (hot: boolean) => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();

  const stepsRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={t('hud.combine.selectionStepAria')}>
        <span
          data-step-state={targetCount > 0 ? 'done' : pick === 'target' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', pick === 'target', targetCount > 0, false, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setPick('target')}
            aria-pressed={pick === 'target'}
            aria-required={targetCount === 0 ? true : undefined}
            style={hudStepHitStateBtnStyle('solid', pick === 'target', targetCount > 0)}
            title={
              targetCount > 0
                ? t('hud.combine.step1Done')
                : t('hud.combine.step1Req')
            }
          >
            <HudStepBadge step={1} active={pick === 'target'} done={targetCount > 0} />
            <span style={hudStepTextStyle}>{targetLabel}</span>
          </button>
          {targetCount > 0 && (
            <button
              type="button"
              aria-label={t('hud.combine.clearTarget')}
              title={t('hud.combine.clearTarget')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearTargets();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>

        <span
          data-step-state={toolCount > 0 ? 'done' : pick === 'tool' ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('solid', pick === 'tool', toolCount > 0, true, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setPick('tool')}
            aria-pressed={pick === 'tool'}
            aria-required={toolCount === 0 ? true : undefined}
            style={hudStepHitStateBtnStyle('solid', pick === 'tool', toolCount > 0)}
            title={
              toolCount > 0
                ? t('hud.combine.step2Done', { count: toolCount })
                : t('hud.combine.step2Req')
            }
          >
            <HudStepBadge step={2} active={pick === 'tool'} done={toolCount > 0} />
            <span style={hudStepTextStyle}>
              {toolCount > 0 ? t('hud.combine.toolsCount', { count: toolCount }) : t('hud.combine.selectTools')}
            </span>
          </button>
          {toolCount > 0 && (
            <button
              type="button"
              aria-label={t('hud.combine.clearTools')}
              title={t('hud.combine.clearTools')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearTools();
              }}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </span>
      </HudSteps>
    </div>
  );

  const commitTitle = committing
    ? t('hud.combine.applying')
    : canCommit
      ? t('hud.combine.applyEnter')
      : targetCount === 0 && toolCount === 0
        ? t('hud.combine.selectBothFirst')
        : targetCount === 0
          ? t('hud.combine.selectTargetFirst')
          : t('hud.combine.selectToolsFirst');

  return (
    <>
      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsRow}
        </div>
      ) : (
        stepsRow
      )}

      <HudSection title={t('hud.common.operation')} divided={isVertical}>
        <HudSegmented connected ariaLabel={t('hud.combine.opAria')}>
          {(
            [
              ['join', t('hud.common.join')],
              ['cut', t('hud.common.cut')],
              ['intersect', t('hud.common.intersect')],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={operation === id}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setOperation(id as CombineOperation)}
              style={adaptiveModeBtnStyle('solid', operation === id, layout, { height: 26 })}
            >
              {label}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudCheckbox
        checked={keepTools}
        onChange={setKeepTools}
        label={t('hud.combine.keepTools')}
        title={t('hud.combine.keepToolsTitle')}
      />

      {operation === 'cut' && (
        <HudSection divided horizontalFullRow>
          <HudCheckbox
            checked={clearanceEnabled}
            onChange={setClearanceEnabled}
            label={t('hud.combine.clearance')}
            title={t('hud.combine.clearanceTitle')}
          />

          {clearanceEnabled && (
            <>
              <HudField label={t('hud.common.offset')} hideLabelInHorizontal>
                <label style={adaptiveFieldBoxStyle('solid', clearanceHot, layout)}>
                  <VariableOfferInput
                    value={clearance.replace(/\s*mm$/i, '')}
                    placeholder="0.1"
                    aria-label={t('hud.combine.clearanceAria')}
                    inputMode="decimal"
                    autoComplete="off"
                    spellCheck={false}
                    onFocus={(event) => {
                      setClearanceHot(true);
                      event.currentTarget.select();
                    }}
                    onBlur={() => setClearanceHot(false)}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowUp') {
                        event.preventDefault();
                        stepClearance(0.01);
                      } else if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        stepClearance(-0.01);
                      }
                    }}
                    onChange={(event) => setClearance(event.target.value)}
                    style={adaptiveInputStyle(layout, 50, clearance.replace(/\s*mm$/i, ''))}
                  />
                  <LengthUnitLabel style={clearanceUnitStyle} />
                  <span style={stepperColStyle}>
                    <button
                      type="button"
                      aria-label={t('hud.combine.incClearanceAria')}
                      title={t('hud.combine.incClearanceTitle')}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => stepClearance(0.01)}
                      style={stepperBtnStyle(true)}
                    >
                      <ChevronUp size={11} strokeWidth={2.2} />
                    </button>
                    <button
                      type="button"
                      aria-label={t('hud.combine.decClearanceAria')}
                      title={t('hud.combine.decClearanceTitle')}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => stepClearance(-0.01)}
                      style={stepperBtnStyle(false)}
                    >
                      <ChevronDown size={11} strokeWidth={2.2} />
                    </button>
                  </span>
                </label>
              </HudField>

              {(() => {
                const hasFilament = printProfile && profileMaterials(printProfile).length > 0;
                const presets = hasFilament
                  ? ([
                      [
                        t('hud.combine.presetSnug'),
                        printProfile.material.clearanceSnugMm,
                        t('hud.combine.matSnugTip', {
                          name: printProfile.material.name,
                          mm: printProfile.material.clearanceSnugMm,
                        }),
                      ],
                      [
                        t('hud.combine.presetStd'),
                        printProfile.material.clearanceStandardMm,
                        t('hud.combine.matStdTip', {
                          name: printProfile.material.name,
                          mm: printProfile.material.clearanceStandardMm,
                        }),
                      ],
                      [
                        t('hud.combine.presetLoose'),
                        printProfile.material.clearanceLooseMm,
                        t('hud.combine.matLooseTip', {
                          name: printProfile.material.name,
                          mm: printProfile.material.clearanceLooseMm,
                        }),
                      ],
                    ] as const)
                  : ([
                      [t('hud.combine.presetSnug'), 0.15, t('hud.combine.defSnugTip')],
                      [t('hud.combine.presetStd'), 0.2, t('hud.combine.defStdTip')],
                      [t('hud.combine.presetLoose'), 0.35, t('hud.combine.defLooseTip')],
                    ] as const);
                return (
                  <HudSegmented connected ariaLabel={t('hud.combine.presetsAria')}>
                    {presets.map(([label, mm, tip]) => {
                      const num = Number.parseFloat(clearance);
                      const isActive = Number.isFinite(num) && Math.abs(num - mm) < 1e-4;
                      return (
                        <button
                          key={label}
                          type="button"
                          aria-pressed={isActive}
                          title={tip}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => setClearance(String(mm))}
                          style={adaptiveModeBtnStyle('solid', isActive, layout, {
                            height: 24,
                            fontSize: 10.5,
                            padding: '0 6px',
                          })}
                        >
                          {label} {mm}
                        </button>
                      );
                    })}
                  </HudSegmented>
                );
              })()}

              <HudSegmented connected ariaLabel={t('hud.combine.scopeAria')}>
                <button
                  type="button"
                  aria-pressed={clearanceScope === 'all'}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setClearanceScope('all')}
                  style={adaptiveModeBtnStyle('solid', clearanceScope === 'all', layout, { height: 26 })}
                  title={t('hud.combine.allFacesTitle')}
                >
                  {t('hud.combine.allFaces')}
                </button>
                <button
                  type="button"
                  aria-pressed={clearanceScope === 'faces'}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setClearanceScope('faces')}
                  style={adaptiveModeBtnStyle('solid', clearanceScope === 'faces', layout, { height: 26 })}
                  title={t('hud.combine.pickFacesTitle')}
                >
                  {t('hud.combine.pickFaces')}
                </button>
              </HudSegmented>

              {clearanceScope === 'faces' && (
                <HudPair fullWidthInVertical>
                  <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
                    <HudSteps ariaLabel={t('hud.combine.clearanceFaceAria')}>
                      <span
                        data-step-state={
                          clearanceFacesCount > 0
                            ? 'done'
                            : pick === 'clearanceFaces'
                              ? 'active'
                              : 'missing'
                        }
                        style={hudStepSegmentStateStyle(
                          'solid',
                          pick === 'clearanceFaces',
                          clearanceFacesCount > 0,
                          false,
                          isVertical,
                        )}
                      >
                        <button
                          type="button"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => setPick('clearanceFaces')}
                          aria-pressed={pick === 'clearanceFaces'}
                          aria-required={clearanceFacesCount === 0 ? true : undefined}
                          style={hudStepHitStateBtnStyle(
                            'solid',
                            pick === 'clearanceFaces',
                            clearanceFacesCount > 0,
                          )}
                          title={t('hud.combine.clearanceFaceTitle')}
                        >
                          <HudStepBadge
                            step={1}
                            active={pick === 'clearanceFaces'}
                            done={clearanceFacesCount > 0}
                          />
                          <span style={hudStepTextStyle}>
                            {clearanceFacesCount > 0
                              ? t('hud.common.facesCount', { count: clearanceFacesCount })
                              : t('hud.combine.selectFacesCap')}
                          </span>
                        </button>
                        {clearanceFacesCount > 0 && (
                          <button
                            type="button"
                            aria-label={t('hud.combine.clearPickedFaces')}
                            title={t('hud.combine.clearPickedFaces')}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              clearClearanceFaces();
                            }}
                            style={clearBtnStyle}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    </HudSteps>
                  </div>
                </HudPair>
              )}
            </>
          )}

          {previewBusy && (
            <span
              role="status"
              aria-label={t('hud.combine.updatingPreviewAria')}
              title={t('hud.combine.updatingPreviewTitle')}
              style={previewBusyRowStyle}
            >
              <style>{`@keyframes gcad-combine-spin { to { transform: rotate(360deg); } }`}</style>
              <span aria-hidden="true" style={spinnerStyle} />
              <span>{t('hud.combine.previewBusy')}</span>
            </span>
          )}
        </HudSection>
      )}

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit || committing}
          style={commitBtnStyle(!canCommit || committing)}
          title={commitTitle}
        >
          {committing ? t('hud.combine.applyingBtn') : t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const clearBtnStyle: React.CSSProperties = {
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

function commitBtnStyle(disabled: boolean): React.CSSProperties {
  return { ...hudCommitBtnStyle('solid', disabled), height: 26, padding: '0 11px' };
}

const clearanceUnitStyle: React.CSSProperties = {
  ...hudUnitStyle,
  paddingRight: 5,
};

const stepperColStyle: React.CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  height: '100%',
  borderLeft: `1px solid ${cssVar('border')}`,
  flexShrink: 0,
};

const previewBusyRowStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontSize: 11,
  color: cssVar('text-muted'),
  whiteSpace: 'nowrap',
};

const spinnerStyle: React.CSSProperties = {
  width: 11,
  height: 11,
  borderRadius: '50%',
  border: `2px solid ${cssVar('border-strong')}`,
  borderTopColor: cssVar('palette-solid'),
  animation: 'gcad-combine-spin 0.75s linear infinite',
  flexShrink: 0,
};

function stepperBtnStyle(top: boolean): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 18,
    height: '50%',
    padding: 0,
    border: 'none',
    borderBottom: top ? `1px solid ${cssVar('border')}` : 'none',
    background: cssVar('section-bg'),
    color: cssVar('text'),
    cursor: 'pointer',
    lineHeight: 1,
  };
}

const copyErrorBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 20,
  height: 20,
  padding: 0,
  flexShrink: 0,
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 4,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  cursor: 'pointer',
};
