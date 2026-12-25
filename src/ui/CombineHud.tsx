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

export function combineTargetChipLabel(targetId: string | null, targetName?: string): string {
  if (!targetId) return 'Target (0/1)';
  return targetName ? `Target: ${targetName}` : 'Target (1)';
}

export function CombineHud() {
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
  const targetLabel = targetId ? combineTargetChipLabel(targetId, targetName) : 'Select target';
  const canCommit = targetBodies.length > 0 && toolBodies.length > 0;
  const displayError = error ?? previewError;

  const copyBtn = displayError ? (
    <button
      type="button"
      aria-label={copiedError ? 'Copied error' : 'Copy error'}
      title={copiedError ? 'Copied' : 'Copy error message'}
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
      title="Combine"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel combine"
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
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();

  const stepsRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel="Combine selection step">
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
                ? 'Step 1 complete — click to change target body'
                : 'Required — Step 1: Select target body (Tab to switch)'
            }
          >
            <HudStepBadge step={1} active={pick === 'target'} done={targetCount > 0} />
            <span style={hudStepTextStyle}>{targetLabel}</span>
          </button>
          {targetCount > 0 && (
            <button
              type="button"
              aria-label="Clear target body"
              title="Clear target body"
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
                ? `Step 2 complete (${toolCount} selected) — click to add/change tool bodies`
                : 'Required — Step 2: Select tool bodies (Tab to switch)'
            }
          >
            <HudStepBadge step={2} active={pick === 'tool'} done={toolCount > 0} />
            <span style={hudStepTextStyle}>
              {toolCount > 0 ? `Tools (${toolCount})` : 'Select tools'}
            </span>
          </button>
          {toolCount > 0 && (
            <button
              type="button"
              aria-label="Clear tool bodies"
              title="Clear tool bodies"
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
    ? 'Applying combine…'
    : canCommit
      ? 'Apply combine (Enter)'
      : targetCount === 0 && toolCount === 0
        ? 'Select a target body and tool bodies first'
        : targetCount === 0
          ? 'Select a target body first'
          : 'Select tool bodies first';

  return (
    <>
      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsRow}
        </div>
      ) : (
        stepsRow
      )}

      <HudSection title="Operation" divided={isVertical}>
        <HudSegmented connected ariaLabel="Combine operation">
          {(
            [
              ['join', 'Join'],
              ['cut', 'Cut'],
              ['intersect', 'Intersect'],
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
        label="Keep Tools"
        title="Keep tool bodies in the model after combining"
      />

      {operation === 'cut' && (
        <HudSection divided horizontalFullRow>
          <HudCheckbox
            checked={clearanceEnabled}
            onChange={setClearanceEnabled}
            label="Clearance"
            title="Offset tool body faces outward before cutting to add fit clearance"
          />

          {clearanceEnabled && (
            <>
              <HudField label="Offset" hideLabelInHorizontal>
                <label style={adaptiveFieldBoxStyle('solid', clearanceHot, layout)}>
                  <VariableOfferInput
                    value={clearance.replace(/\s*mm$/i, '')}
                    placeholder="0.1"
                    aria-label="Cut clearance in millimeters"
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
                      aria-label="Increase clearance by 0.01 mm"
                      title="Increase by 0.01 mm"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => stepClearance(0.01)}
                      style={stepperBtnStyle(true)}
                    >
                      <ChevronUp size={11} strokeWidth={2.2} />
                    </button>
                    <button
                      type="button"
                      aria-label="Decrease clearance by 0.01 mm"
                      title="Decrease by 0.01 mm"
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
                      ['Snug', printProfile.material.clearanceSnugMm, `${printProfile.material.name} snug clearance`],
                      ['Std', printProfile.material.clearanceStandardMm, `${printProfile.material.name} standard clearance`],
                      ['Loose', printProfile.material.clearanceLooseMm, `${printProfile.material.name} loose clearance`],
                    ] as const)
                  : ([
                      ['Snug', 0.15, 'Snug 3D-print clearance (0.15 mm)'],
                      ['Std', 0.2, 'Standard 3D-print clearance (0.2 mm)'],
                      ['Loose', 0.35, 'Loose 3D-print clearance (0.35 mm)'],
                    ] as const);
                return (
                  <HudSegmented connected ariaLabel="Cut clearance presets">
                    {presets.map(([label, mm, tip]) => {
                      const num = Number.parseFloat(clearance);
                      const isActive = Number.isFinite(num) && Math.abs(num - mm) < 1e-4;
                      return (
                        <button
                          key={label}
                          type="button"
                          aria-pressed={isActive}
                          title={`${tip} (${mm} mm)`}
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

              <HudSegmented connected ariaLabel="Clearance scope">
                <button
                  type="button"
                  aria-pressed={clearanceScope === 'all'}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setClearanceScope('all')}
                  style={adaptiveModeBtnStyle('solid', clearanceScope === 'all', layout, { height: 26 })}
                  title="Apply clearance to all faces of tool bodies"
                >
                  All Faces
                </button>
                <button
                  type="button"
                  aria-pressed={clearanceScope === 'faces'}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setClearanceScope('faces')}
                  style={adaptiveModeBtnStyle('solid', clearanceScope === 'faces', layout, { height: 26 })}
                  title="Pick specific faces on tool bodies to offset"
                >
                  Pick Faces
                </button>
              </HudSegmented>

              {clearanceScope === 'faces' && (
                <HudPair fullWidthInVertical>
                  <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
                    <HudSteps ariaLabel="Clearance face selection">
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
                          title="Click faces on tool bodies in the viewport"
                        >
                          <HudStepBadge
                            step={1}
                            active={pick === 'clearanceFaces'}
                            done={clearanceFacesCount > 0}
                          />
                          <span style={hudStepTextStyle}>
                            {clearanceFacesCount > 0
                              ? `Faces (${clearanceFacesCount})`
                              : 'Select Faces'}
                          </span>
                        </button>
                        {clearanceFacesCount > 0 && (
                          <button
                            type="button"
                            aria-label="Clear picked clearance faces"
                            title="Clear picked clearance faces"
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
              aria-label="Updating cut preview"
              title="Updating cut preview…"
              style={previewBusyRowStyle}
            >
              <style>{`@keyframes gcad-combine-spin { to { transform: rotate(360deg); } }`}</style>
              <span aria-hidden="true" style={spinnerStyle} />
              <span>Preview…</span>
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
          {committing ? 'Applying…' : 'OK'}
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
