/**
 * Schema-driven React HUD for all declarative Kerno plugins (`src/plugins/PluginHud.tsx`).
 *
 * Automatically renders Kerno's native multi-step placement UI (`HudSteps` + `QuickPlaneButton`
 * for `plane` and `point` inputs) alongside `VariableOfferInput` expressions, custom styled
 * ▲/▼ numeric steppers, checkboxes, segmented buttons, and drag-to-type 3D arrow binding.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { formatUserLength } from '../core/expressions/units';
import { checkBedFit, resolveToolPrintContext } from '../print/printToolMath';
import { formatSketchMm } from '../sketch/snaps';
import { BedOverflowBanner } from '../ui/BedOverflowBanner';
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
} from '../ui/ToolHudShell';
import { QuickPlaneButton, launchQuickPlane, resolveQuickPrimitivePlane } from '../ui/QuickPlaneButton';
import { VariableOfferInput } from '../ui/VariableOfferInput';
import { bindDraggedInput } from '../ui/dragInput';
import { hudCommitBtnStyle, hudUnitStyle } from '../ui/hudStyles';
import { LengthUnitLabel } from '../ui/UnitLabel';
import { cssVar } from '../ui/theme';
import {
  getActivePluginDef,
  parsePluginLengthMm,
  usePluginToolStore,
  type PluginPickMode,
} from './session';
import { tryBuildFastPluginPreview } from './fastPreview';
import type {
  KernoPluginDef,
  PluginFaceValue,
  PluginInputDef,
  PluginNumberInputDef,
  PluginPlaneValue,
  PluginPointValue,
} from './types';

function roundStepValue(val: number, step: number): number {
  const decimals = Math.max(0, (String(step).split('.')[1] ?? '').length);
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function planeLabel(plane: PluginPlaneValue | null | undefined, fallback: string): string {
  if (!plane) return fallback;
  if (plane.kind === 'datum') return (plane.datum ?? 'xy').toUpperCase();
  if (plane.kind === 'construction') return 'Plane';
  return 'Face';
}

function PluginNumberStepper({
  input,
  value,
  onChange,
}: {
  input: PluginNumberInputDef;
  value: number;
  onChange: (next: number) => void;
}) {
  const layout = useHudLayout();
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(String(value));
  }, [value, focused]);

  const step = input.step ?? (input.integer ? 1 : 0.5);

  const clampAndApply = (raw: number) => {
    let next = input.integer ? Math.round(raw) : roundStepValue(raw, step);
    if (input.min !== undefined) next = Math.max(input.min, next);
    if (input.max !== undefined) next = Math.min(input.max, next);
    onChange(next);
    setDraft(String(next));
  };

  return (
    <div style={{ ...adaptiveFieldBoxStyle('primitives', focused, layout), paddingRight: 2 }}>
      <input
        type="text"
        inputMode="decimal"
        value={draft}
        onFocus={(e) => {
          setFocused(true);
          e.currentTarget.select();
        }}
        onBlur={() => {
          setFocused(false);
          const n = Number.parseFloat(draft.replace(',', '.'));
          if (Number.isFinite(n)) clampAndApply(n);
          else setDraft(String(value));
        }}
        onChange={(e) => {
          const text = e.target.value;
          setDraft(text);
          const n = Number.parseFloat(text.replace(',', '.'));
          if (Number.isFinite(n)) {
            let next = input.integer ? Math.round(n) : n;
            if (input.min !== undefined) next = Math.max(input.min, next);
            if (input.max !== undefined) next = Math.min(input.max, next);
            onChange(next);
          }
        }}
        style={adaptiveInputStyle(layout, 58)}
      />
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 1,
          marginLeft: 2,
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Increase ${input.label}`}
          onClick={() => clampAndApply(value + step)}
          style={stepperBtnStyle}
        >
          ▲
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Decrease ${input.label}`}
          onClick={() => clampAndApply(value - step)}
          style={stepperBtnStyle}
        >
          ▼
        </button>
      </div>
    </div>
  );
}

const stepperBtnStyle: React.CSSProperties = {
  width: 16,
  height: 11,
  padding: 0,
  border: `1px solid ${cssVar('border')}`,
  borderRadius: 3,
  background: cssVar('surface-subtle'),
  color: cssVar('text-muted'),
  fontSize: 7,
  lineHeight: 1,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
};

const clearStepBtnStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  cursor: 'pointer',
  padding: '0 5px 0 2px',
  fontSize: 12,
  lineHeight: 1,
};

function PluginHudBody({
  def,
  values,
  pickMode,
  setValue,
  startPickingPlane,
  clearPlane,
  startPickingPoint,
  clearPoint,
  startPickingFace,
  clearFace,
}: {
  def: KernoPluginDef;
  values: Record<string, unknown>;
  pickMode: PluginPickMode;
  setValue: (id: string, val: unknown) => void;
  startPickingPlane: (id: string) => void;
  clearPlane: (id: string) => void;
  startPickingPoint: (id: string, planeInputId?: string) => void;
  clearPoint: (id: string) => void;
  startPickingFace: (id: string) => void;
  clearFace: (id: string) => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const doc = useDocumentStore((s) => s.document);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [hotField, setHotField] = useState<string | null>(null);

  const bedCheck = useMemo(() => {
    if (pickMode !== null) return null;
    const ctx = resolveToolPrintContext(doc, null);
    if (!ctx) return null;
    const scene = tryBuildFastPluginPreview(def, values, doc);
    if (!scene) return null;
    const p = scene.primitive;
    let dx = 0, dy = 0, dz = 0;
    if (p.kind === 'box') {
      dx = p.length; dy = p.width; dz = p.height;
    } else if (p.kind === 'cylinder') {
      dx = p.diameter; dy = p.diameter; dz = p.height;
    } else if (p.kind === 'sphere') {
      dx = p.diameter; dy = p.diameter; dz = p.diameter;
    } else {
      dx = p.diameter + p.thickness; dy = dx; dz = p.thickness;
    }
    if (dx <= 0 && dy <= 0 && dz <= 0) return null;
    const check = checkBedFit(dx, dy, dz, ctx.profile);
    return check.fits ? null : check;
  }, [def, values, doc, pickMode]);

  const handleSetBedMax = () => {
    if (!bedCheck) return;
    for (const inp of def.inputs) {
      if (inp.type !== 'length' || !inp.gizmo) continue;
      const cur = parsePluginLengthMm(values[inp.id]);
      if (cur === null) continue;
      const limit =
        inp.gizmo === 'x' ? bedCheck.matchedBedX : inp.gizmo === 'y' ? bedCheck.matchedBedY : bedCheck.bedZ;
      if (Math.abs(cur) > limit) {
        setValue(inp.id, formatUserLength((cur < 0 ? -1 : 1) * limit));
      }
    }
  };

  useEffect(() => {
    const unsubs: (() => void)[] = [];
    for (const inp of def.inputs) {
      if (inp.type === 'length' && inp.gizmo) {
        unsubs.push(
          bindDraggedInput(`plugin-${inp.id}`, () => inputRefs.current[inp.id] ?? null),
        );
      }
    }
    return () => {
      for (const u of unsubs) u();
    };
  }, [def]);

  const placementInputs = def.inputs.filter(
    (i) => i.type === 'plane' || i.type === 'point',
  );
  const isWideSelect = (i: PluginInputDef): boolean => {
    if (i.type !== 'select' || i.options.length > 4) return false;
    const totalChars = i.options.reduce((sum, o) => sum + o.label.length, 0);
    return i.options.length >= 3 || totalChars > 14;
  };
  const inlineParamInputs = def.inputs.filter(
    (i) => i.type !== 'plane' && i.type !== 'point' && !isWideSelect(i),
  );
  const sectionSelectInputs = def.inputs.filter(isWideSelect);
  const firstPlaneInput = placementInputs.find((i) => i.type === 'plane');
  const placementComplete = placementInputs.every(
    (i) => i.optional || Boolean(values[i.id]),
  );

  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    if (!firstPlaneInput) return;
    const prevPlane = values[firstPlaneInput.id] as PluginPlaneValue | null | undefined;
    launchQuickPlane(kind, def.name, (planeId) => {
      const store = usePluginToolStore.getState();
      store.open(def.id);
      const nextPlane = resolveQuickPrimitivePlane(planeId) ?? prevPlane;
      if (nextPlane) store.pickPlane(nextPlane, null);
    });
  };

  const renderParamField = (inp: PluginInputDef) => {
    switch (inp.type) {
      case 'length': {
        const val = String(values[inp.id] ?? inp.default ?? '20');
        return (
          <HudField key={inp.id} label={inp.label}>
            <label style={adaptiveFieldBoxStyle('primitives', hotField === inp.id, layout)}>
              <VariableOfferInput
                ref={(el) => {
                  inputRefs.current[inp.id] = el;
                }}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={val}
                onFocus={() => {
                  setHotField(inp.id);
                  if (inp.gizmo) usePluginToolStore.getState().setActiveGizmoInputId(inp.id);
                }}
                onBlur={() => setHotField(null)}
                onChange={(e) => setValue(inp.id, e.target.value)}
                style={adaptiveInputStyle(layout, 56, val)}
              />
              <LengthUnitLabel style={hudUnitStyle} />
            </label>
          </HudField>
        );
      }

      case 'angle': {
        const val = String(values[inp.id] ?? inp.default ?? '0');
        return (
          <HudField key={inp.id} label={inp.label}>
            <label style={adaptiveFieldBoxStyle('primitives', hotField === inp.id, layout)}>
              <VariableOfferInput
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={val}
                onFocus={() => setHotField(inp.id)}
                onBlur={() => setHotField(null)}
                onChange={(e) => setValue(inp.id, e.target.value)}
                style={adaptiveInputStyle(layout, 56, val)}
              />
              <span style={hudUnitStyle}>°</span>
            </label>
          </HudField>
        );
      }

      case 'number': {
        const num = Number(values[inp.id] ?? inp.default ?? 0);
        return (
          <HudField key={inp.id} label={inp.label}>
            <PluginNumberStepper
              input={inp}
              value={Number.isFinite(num) ? num : inp.default}
              onChange={(next) => setValue(inp.id, next)}
            />
          </HudField>
        );
      }

      case 'text': {
        const val = String(values[inp.id] ?? inp.default ?? '');
        return (
          <HudField key={inp.id} label={inp.label}>
            <div style={adaptiveFieldBoxStyle('primitives', hotField === inp.id, layout)}>
              <input
                type="text"
                value={val}
                placeholder={inp.placeholder}
                onFocus={() => setHotField(inp.id)}
                onBlur={() => setHotField(null)}
                onChange={(e) => setValue(inp.id, e.target.value)}
                style={{ ...adaptiveInputStyle(layout, 120, val), textAlign: 'left' }}
              />
            </div>
          </HudField>
        );
      }

      case 'boolean': {
        const checked = Boolean(values[inp.id] ?? inp.default);
        return (
          <HudCheckbox
            key={inp.id}
            checked={checked}
            onChange={(next) => setValue(inp.id, next)}
            label={inp.label}
            title={inp.description}
          />
        );
      }

      case 'select': {
        const val = String(values[inp.id] ?? inp.default ?? inp.options[0]?.value ?? '');
        if (inp.options.length <= 4) {
          return (
            <HudField key={inp.id} label={inp.label}>
              <HudSegmented ariaLabel={inp.label} connected>
                {inp.options.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    aria-pressed={val === o.value}
                    onClick={() => setValue(inp.id, o.value)}
                    style={adaptiveModeBtnStyle('primitives', val === o.value, layout)}
                  >
                    {o.label}
                  </button>
                ))}
              </HudSegmented>
            </HudField>
          );
        }
        return (
          <HudField key={inp.id} label={inp.label}>
            <select
              value={val}
              onChange={(e) => setValue(inp.id, e.target.value)}
              style={{
                height: 26,
                borderRadius: 6,
                border: `1px solid ${cssVar('border-strong')}`,
                background: cssVar('surface-subtle'),
                color: cssVar('text'),
                fontSize: 11.5,
                padding: '0 6px',
              }}
            >
              {inp.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </HudField>
        );
      }

      case 'face': {
        const face = values[inp.id] as PluginFaceValue | null | undefined;
        const picking = pickMode?.kind === 'face' && pickMode.inputId === inp.id;
        return (
          <HudField key={inp.id} label={inp.label}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                onClick={() => startPickingFace(inp.id)}
                style={{
                  flex: 1,
                  height: 26,
                  padding: '0 8px',
                  borderRadius: 6,
                  border: `1px solid ${
                    picking
                      ? cssVar('accent')
                      : face
                        ? 'rgba(52, 211, 153, 0.55)'
                        : cssVar('border-strong')
                  }`,
                  background: picking
                    ? 'rgba(243, 220, 162, 0.14)'
                    : cssVar('surface-subtle'),
                  color: picking ? cssVar('accent') : cssVar('text'),
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  textAlign: 'left',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {picking
                  ? 'Click a face…'
                  : face
                    ? 'Face selected'
                    : inp.optional
                      ? 'Origin (click to pick)'
                      : 'Select face…'}
              </button>
              {face ? (
                <button
                  type="button"
                  onClick={() => clearFace(inp.id)}
                  title="Clear face"
                  style={{
                    width: 24,
                    height: 26,
                    borderRadius: 6,
                    border: `1px solid ${cssVar('border')}`,
                    background: cssVar('surface-subtle'),
                    color: cssVar('text-muted'),
                    cursor: 'pointer',
                    fontSize: 12,
                  }}
                >
                  ×
                </button>
              ) : null}
            </div>
          </HudField>
        );
      }

      default:
        return null;
    }
  };

  return (
    <>
      {placementInputs.length > 0 ? (
        <HudPair gap={5} fullWidthInVertical>
          <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
            <HudSteps ariaLabel={`${def.name} placement steps`}>
              {placementInputs.map((inp, idx) => {
                if (inp.type === 'plane') {
                  const plane = values[inp.id] as PluginPlaneValue | null | undefined;
                  const has = Boolean(plane);
                  const isActive = pickMode?.kind === 'plane' && pickMode.inputId === inp.id;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : 'active'}
                      style={hudStepSegmentStateStyle('primitives', isActive, has, idx > 0, isVertical)}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => startPickingPlane(inp.id)}
                        aria-pressed={isActive}
                        style={hudStepHitStateBtnStyle('primitives', isActive, has)}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <span style={hudStepTextStyle}>{planeLabel(plane, inp.label)}</span>
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => clearPlane(inp.id)}
                          style={clearStepBtnStyle}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  );
                }
                const pt = values[inp.id] as PluginPointValue | null | undefined;
                const has = Boolean(pt);
                const isActive = pickMode?.kind === 'point' && pickMode.inputId === inp.id;
                const ptText = pt
                  ? `${formatSketchMm(pt.uv[0])}, ${formatSketchMm(pt.uv[1])}`
                  : inp.label;
                return (
                  <span
                    key={inp.id}
                    data-step-state={has ? 'done' : isActive ? 'active' : 'missing'}
                    style={hudStepSegmentStateStyle('primitives', isActive, has, idx > 0, isVertical)}
                  >
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => startPickingPoint(inp.id, inp.type === 'point' ? inp.on : undefined)}
                      aria-pressed={isActive}
                      style={hudStepHitStateBtnStyle('primitives', isActive, has)}
                    >
                      <HudStepBadge step={idx + 1} active={isActive} done={has} />
                      <span style={hudStepTextStyle}>{ptText}</span>
                    </button>
                    {has ? (
                      <button
                        type="button"
                        aria-label={`Clear ${inp.label}`}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => clearPoint(inp.id)}
                        style={clearStepBtnStyle}
                      >
                        ×
                      </button>
                    ) : null}
                  </span>
                );
              })}
            </HudSteps>
          </div>
          {firstPlaneInput ? <QuickPlaneButton toolLabel={def.name} onLaunch={handleQuickPlane} /> : null}
        </HudPair>
      ) : null}

      {placementComplete && inlineParamInputs.length > 0 ? (
        <HudSection title="Parameters">{inlineParamInputs.map(renderParamField)}</HudSection>
      ) : null}

      {placementComplete
        ? sectionSelectInputs.map((inp) => {
            if (inp.type !== 'select') return null;
            const val = String(values[inp.id] ?? inp.default ?? inp.options[0]?.value ?? '');
            return (
              <HudSection key={inp.id} title={inp.label}>
                <HudSegmented ariaLabel={inp.label} connected>
                  {inp.options.map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      aria-pressed={val === o.value}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setValue(inp.id, o.value)}
                      style={{
                        ...adaptiveModeBtnStyle('primitives', val === o.value, layout),
                        height: isVertical ? 28 : 26,
                        padding: isVertical ? '0 5px' : '0 8px',
                        fontSize: isVertical ? 11 : 11.5,
                      }}
                    >
                      {o.label}
                    </button>
                  ))}
                </HudSegmented>
              </HudSection>
            );
          })
        : null}

      <BedOverflowBanner check={bedCheck} onSetMax={handleSetBedMax} />

      <HudActions>
        <button
          type="submit"
          disabled={!placementComplete || pickMode !== null}
          style={{
            ...hudCommitBtnStyle('primitives', !placementComplete || pickMode !== null),
            ...(placementComplete && pickMode === null ? {} : { opacity: 0.45, cursor: 'not-allowed' }),
          }}
          title={placementComplete && pickMode === null ? 'Apply (Enter)' : 'Complete placement steps first'}
        >
          OK
        </button>
      </HudActions>
    </>
  );
}

export function PluginHud() {
  const active = usePluginToolStore((s) => s.active);
  const pluginId = usePluginToolStore((s) => s.pluginId);
  const editingId = usePluginToolStore((s) => s.editingId);
  const values = usePluginToolStore((s) => s.values);
  const pickMode = usePluginToolStore((s) => s.pickMode);
  const error = usePluginToolStore((s) => s.error);
  const setValue = usePluginToolStore((s) => s.setValue);
  const startPickingPlane = usePluginToolStore((s) => s.startPickingPlane);
  const clearPlane = usePluginToolStore((s) => s.clearPlane);
  const startPickingPoint = usePluginToolStore((s) => s.startPickingPoint);
  const clearPoint = usePluginToolStore((s) => s.clearPoint);
  const startPickingFace = usePluginToolStore((s) => s.startPickingFace);
  const clearFace = usePluginToolStore((s) => s.clearFace);
  const commit = usePluginToolStore((s) => s.commit);
  const close = usePluginToolStore((s) => s.close);

  const def = getActivePluginDef({ active, pluginId });
  if (!active || !def) return null;

  const needsWiderHud =
    def.inputs.filter((i) => i.type === 'plane' || i.type === 'point').length >= 2 ||
    def.inputs.some((i) => i.type === 'select' && i.options.length >= 3 && i.options.length <= 4);

  return (
    <ToolHudShell
      category="primitives"
      toolId={`plugin-${def.id}`}
      title={editingId ? `Edit ${def.name}` : def.name}
      verticalWidth={needsWiderHud ? 256 : undefined}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel"
      error={error}
    >
      <PluginHudBody
        def={def}
        values={values}
        pickMode={pickMode}
        setValue={setValue}
        startPickingPlane={startPickingPlane}
        clearPlane={clearPlane}
        startPickingPoint={startPickingPoint}
        clearPoint={clearPoint}
        startPickingFace={startPickingFace}
        clearFace={clearFace}
      />
    </ToolHudShell>
  );
}
