/**
 * Schema-driven React HUD for all declarative Kerno plugins (`src/plugins/PluginHud.tsx`).
 *
 * Automatically renders Kerno's native multi-step placement UI (`HudSteps` + `QuickPlaneButton`
 * for `plane` and `point` inputs) alongside `VariableOfferInput` expressions, custom styled
 * ▲/▼ numeric steppers, checkboxes, segmented buttons, and drag-to-type 3D arrow binding.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Check, Copy, FlipHorizontal2, RotateCw } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { formatUserLength } from '../core/expressions/units';
import { pathPolylineLength } from '../kernel/pattern';
import { profileMaterials } from '../print/printProfiles';
import { checkBedFit, orientedSolidSpans, resolveToolPrintContext } from '../print/printToolMath';
import { useKernelStore } from '../kernel/client';
import { formatSketchMm } from '../sketch/snaps';
import { useSketchStore } from '../sketch/store';
import type { CircleMode } from '../sketch/circle';
import { useCalibrateStore } from '../solid/calibrateSession';
import { CircleModeIcon } from '../ui/LineToolHud';
import { OriginPickerMark } from '../ui/marks';
import { BedOverflowBanner } from '../ui/BedOverflowBanner';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudQtyStepper,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudStepLabelValue,
  HudSteps,
  HudTabs,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from '../ui/ToolHudShell';
import { QuickPlaneButton, launchQuickPlane, resolveQuickPrimitivePlane } from '../ui/QuickPlaneButton';
import { VariableOfferInput } from '../ui/VariableOfferInput';
import { bindDraggedInput } from '../ui/dragInput';
import type { HudCategory } from '../ui/hudStyles';
import { hudAccent, hudCommitBtnStyle, hudUnitStyle } from '../ui/hudStyles';
import { LengthUnitLabel } from '../ui/UnitLabel';
import { cssVar } from '../ui/theme';
import {
  getActivePluginDef,
  parsePluginLengthMm,
  usePluginToolStore,
  type PluginPickMode,
} from './session';
import { matchesPluginCondition } from './condition';
import { tryBuildFastPluginPreview } from './fastPreview';
import type {
  KernoPluginDef,
  PluginAxisValue,
  PluginBodyValue,
  PluginEdgeValue,
  PluginFaceValue,
  PluginInputDef,
  PluginNumberInputDef,
  PluginPathValue,
  PluginPlaneValue,
  PluginPointPairValue,
  PluginPointValue,
  PluginProfileValue,
} from './types';

const SCALE_CALIBRATE_TABS = [
  { id: 'scale', label: 'Scale' },
  { id: 'calibrate', label: 'Calibrate' },
];

function switchScaleToCalibrate(values: Record<string, unknown>) {
  const bodies = Array.isArray(values.bodies) ? (values.bodies as string[]) : [];
  const firstBodyId = bodies[0] ?? null;
  const docNow = useDocumentStore.getState().document;
  const bodyLabel = firstBodyId ? (docNow.bodies[firstBodyId]?.name || firstBodyId) : null;
  usePluginToolStore.getState().close();
  useCalibrateStore
    .getState()
    .open(firstBodyId ? { kind: 'body', bodyId: firstBodyId, label: bodyLabel ?? firstBodyId } : undefined);
}

function roundStepValue(val: number, step: number): number {
  const decimals = Math.max(0, (String(step).split('.')[1] ?? '').length);
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function planeLabel(plane: PluginPlaneValue | null | undefined, fallback: string): string {
  if (!plane) return fallback;
  if (plane.kind === 'datum') return (plane.datum ?? 'xy').toUpperCase();
  if (plane.kind === 'construction') return 'Plane';
  if (plane.kind === 'sketchCurve') {
    const n = plane.lineIds?.length ?? 1;
    return n > 1 ? `${n} curves` : 'Sketch Curve';
  }
  return 'Face';
}

export function pluginHudCategory(def: KernoPluginDef): HudCategory {
  if (def.color) return 'plugins';
  if (def.category === 'Solid') return 'solid';
  if (def.category === 'Construction') return 'construction';
  if (def.category === 'Sketch') return 'sketch';
  if (def.category === 'Custom' || def.category === 'Plugins') return 'plugins';
  return 'primitives';
}

function PluginNumberStepper({
  input,
  value,
  category,
  inputRef,
  onChange,
}: {
  input: PluginNumberInputDef;
  value: number;
  category: HudCategory;
  inputRef?: (el: HTMLInputElement | null) => void;
  onChange: (next: number) => void;
}) {
  const layout = useHudLayout();
  const [draft, setDraft] = useState(String(value));
  const [focused, setFocused] = useState(false);
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const lastTypedValRef = useRef<number | null>(null);

  useEffect(() => {
    // Sync external updates (e.g. 3D arrow drags!) even while the input is focused
    // for drag-to-type — only skip overwriting when the user is mid-typing the same number (e.g. "0.").
    if (focused && lastTypedValRef.current !== null && Math.abs(lastTypedValRef.current - value) < 1e-9) {
      return;
    }
    lastTypedValRef.current = null;
    setDraft(String(value));
    if (focused && localInputRef.current) {
      const el = localInputRef.current;
      requestAnimationFrame(() => {
        if (document.activeElement === el) el.select();
      });
    }
  }, [value, focused]);

  const step = input.step ?? (input.integer ? 1 : 0.5);
  const axisDotColor =
    input.gizmo === 'scale-sx'
      ? '#ef4444'
      : input.gizmo === 'scale-sy'
        ? '#22c55e'
        : input.gizmo === 'scale-sz'
          ? '#3b82f6'
          : null;
  const isScaleFactor =
    input.gizmo === 'scale-factor' ||
    input.gizmo === 'scale-sx' ||
    input.gizmo === 'scale-sy' ||
    input.gizmo === 'scale-sz';

  const clampAndApply = (raw: number) => {
    let next = input.integer ? Math.round(raw) : roundStepValue(raw, step);
    if (input.min !== undefined) next = Math.max(input.min, next);
    if (input.max !== undefined) next = Math.min(input.max, next);
    lastTypedValRef.current = null;
    onChange(next);
    setDraft(String(next));
  };

  return (
    <div style={{ ...adaptiveFieldBoxStyle(category, focused, layout), paddingRight: 2 }}>
      {axisDotColor ? (
        <span
          aria-hidden="true"
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            background: axisDotColor,
            flexShrink: 0,
            marginLeft: 2,
          }}
        />
      ) : null}
      <input
        ref={(el) => {
          localInputRef.current = el;
          inputRef?.(el);
        }}
        type="text"
        inputMode="decimal"
        value={draft}
        onFocus={(e) => {
          setFocused(true);
          e.currentTarget.select();
        }}
        onBlur={() => {
          setFocused(false);
          lastTypedValRef.current = null;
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
            lastTypedValRef.current = next;
            onChange(next);
          }
        }}
        style={adaptiveInputStyle(layout, 54)}
      />
      {isScaleFactor ? <span style={{ ...hudUnitStyle, paddingRight: 2 }}>×</span> : null}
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

function QuickLineIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" style={{ display: 'block' }}>
      <line
        x1="3"
        y1="14.5"
        x2="14.5"
        y2="3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray="2.5 2"
        strokeLinecap="round"
      />
      <circle cx="3" cy="14.5" r="1.6" fill="currentColor" />
      <circle cx="14.5" cy="3" r="1.6" fill="currentColor" />
    </svg>
  );
}

export function PluginHudBody({
  def,
  values,
  pickMode,
  circleMode,
  helperLineCount,
  phoneHeaderInputId,
  previewBusy,
  setValue,
  setCircleMode,
  startPickingPlane,
  clearPlane,
  startPickingPoint,
  clearPoint,
  startPickingFace,
  clearFace,
  startPickingFaces,
  clearFaces,
  startPickingEdges,
  clearEdges,
  startPickingBody,
  clearBody,
  startPickingBodies,
  clearBodies,
  startPickingFeatures,
  clearFeatures,
  startPickingPath,
  clearPath,
  startHelperLine,
}: {
  def: KernoPluginDef;
  values: Record<string, unknown>;
  pickMode: PluginPickMode;
  circleMode: CircleMode;
  helperLineCount: number;
  phoneHeaderInputId: string | null;
  previewBusy: boolean;
  setValue: (id: string, val: unknown) => void;
  setCircleMode: (mode: CircleMode) => void;
  startPickingPlane: (id: string) => void;
  clearPlane: (id: string) => void;
  startPickingPoint: (id: string, planeInputId?: string) => void;
  clearPoint: (id: string) => void;
  startPickingFace: (id: string) => void;
  clearFace: (id: string) => void;
  startPickingFaces: (id: string, sameBody?: boolean) => void;
  clearFaces: (id: string) => void;
  startPickingEdges: (id: string) => void;
  clearEdges: (id: string) => void;
  startPickingBody: (id: string) => void;
  clearBody: (id: string) => void;
  startPickingBodies: (id: string) => void;
  clearBodies: (id: string) => void;
  startPickingFeatures: (id: string) => void;
  clearFeatures: (id: string) => void;
  startPickingPath: (id: string) => void;
  clearPath: (id: string) => void;
  startHelperLine: (planeInputId?: string) => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const doc = useDocumentStore((s) => s.document);
  const showOriginPicker = usePluginToolStore((s) => s.showOriginPicker);
  const renderMode = usePluginToolStore((s) => s.renderMode);
  const setRenderMode = usePluginToolStore((s) => s.setRenderMode);
  const showMeshModeToggle =
    def.meshMode === 'optional' ||
    def.meshMode === 'default' ||
    (def.category === 'Plugins' && def.livePreview !== false);
  const hudCategory: HudCategory = pluginHudCategory(def);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const loftTwistRefs = useRef<(HTMLInputElement | null)[]>([]);
  const activeLoftSectionIndex = usePluginToolStore((s) => s.activeLoftSectionIndex);
  const [hotField, setHotField] = useState<string | null>(null);
  const previewSolids = useKernelStore((s) => s.previewSolids);
  const solids = useKernelStore((s) => s.solids);

  const bedCheck = useMemo(() => {
    if (pickMode !== null) return null;
    const ctx = resolveToolPrintContext(doc, null);
    if (!ctx) return null;
    const scene = tryBuildFastPluginPreview(def, values, doc);
    if (scene) {
      const p = scene.primitive;
      if (p.kind === 'draft-preview' || p.kind === 'pattern-rect-preview' || p.kind === 'pattern-circ-preview' || p.kind === 'pattern-path-preview' || p.kind === 'sweep-preview' || p.kind === 'revolve-preview' || p.kind === 'align-transform') {
        if (p.kind === 'pattern-rect-preview' || p.kind === 'pattern-circ-preview' || p.kind === 'pattern-path-preview' || p.kind === 'sweep-preview' || p.kind === 'revolve-preview' || p.kind === 'align-transform') return null;
        const baseSolid = solids.find((s) => s.bodyId === p.bodyId);
        if (!baseSolid) return null;
        const bodyCtx = resolveToolPrintContext(doc, p.bodyId) ?? ctx;
        const spans = orientedSolidSpans(baseSolid.faces, bodyCtx.upAxis);
        if (!spans) return null;
        const check = checkBedFit(spans.spanX, spans.spanY, spans.spanZ, bodyCtx.profile);
        return check.fits ? null : check;
      }
      if (p.kind === 'scale-transform') {
        for (const bid of p.bodyIds) {
          const baseSolid = solids.find((s) => s.bodyId === bid);
          if (!baseSolid) continue;
          const bodyCtx = resolveToolPrintContext(doc, bid) ?? ctx;
          const spans = orientedSolidSpans(baseSolid.faces, bodyCtx.upAxis);
          if (!spans) continue;
          const check = checkBedFit(spans.spanX * p.sx, spans.spanY * p.sy, spans.spanZ * p.sz, bodyCtx.profile);
          if (!check.fits) return check;
        }
        return null;
      }
      let dx = 0, dy = 0, dz = 0;
      if (p.kind === 'box') {
        dx = p.length; dy = p.width; dz = p.height;
      } else if (p.kind === 'cylinder') {
        dx = p.diameter; dy = p.diameter; dz = p.height;
      } else if (p.kind === 'sphere') {
        dx = p.diameter; dy = p.diameter; dz = p.diameter;
      } else if (p.kind === 'torus') {
        dx = p.diameter + p.thickness; dy = dx; dz = p.thickness;
      } else if (p.kind === 'coil') {
        dx = p.diameter + p.sectionSize; dy = dx; dz = Math.abs(p.height) + p.sectionSize;
      } else if (p.kind === 'mesh' || p.kind === 'multi-mesh') {
        dx = Math.max(0, p.bbox.max[0] - p.bbox.min[0]);
        dy = Math.max(0, p.bbox.max[1] - p.bbox.min[1]);
        dz = Math.max(0, p.bbox.max[2] - p.bbox.min[2]);
      } else if (p.kind === 'sketch-curves') {
        return null;
      } else {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (const pt of p.path.points) {
          if (pt[0] < minX) minX = pt[0];
          if (pt[1] < minY) minY = pt[1];
          if (pt[2] < minZ) minZ = pt[2];
          if (pt[0] > maxX) maxX = pt[0];
          if (pt[1] > maxY) maxY = pt[1];
          if (pt[2] > maxZ) maxZ = pt[2];
        }
        if (Number.isFinite(minX)) {
          dx = (maxX - minX) + p.sectionSize;
          dy = (maxY - minY) + p.sectionSize;
          dz = (maxZ - minZ) + p.sectionSize;
        }
      }
      if (dx <= 0 && dy <= 0 && dz <= 0) return null;
      const check = checkBedFit(dx, dy, dz, ctx.profile);
      return check.fits ? null : check;
    }

    // Kernel-preview plugins (Mirror, Scale, Shell, custom B-Rep plugins):
    // check every preview solid against the active body/document Print Profile!
    if (previewSolids && previewSolids.length > 0) {
      for (const s of previewSolids) {
        const bodyCtx = resolveToolPrintContext(doc, s.bodyId) ?? ctx;
        const spans = orientedSolidSpans(s.faces, bodyCtx.upAxis);
        if (!spans) continue;
        const check = checkBedFit(spans.spanX, spans.spanY, spans.spanZ, bodyCtx.profile);
        if (!check.fits) return check;
      }
    }
    return null;
  }, [def, values, doc, pickMode, previewSolids, solids]);

  const isCondVisible = (inp: PluginInputDef): boolean => {
    if (!('visibleWhen' in inp) || !inp.visibleWhen) return true;
    return matchesPluginCondition(inp.visibleWhen, values);
  };

  const canSetBedMax = useMemo(() => {
    for (const inp of def.inputs) {
      if (!isCondVisible(inp)) continue;
      if (inp.type === 'length' && inp.gizmo && inp.gizmo !== 'scale-distance') return true;
      if (
        inp.type === 'number' &&
        (inp.gizmo === 'scale-factor' || inp.gizmo === 'scale-sx' || inp.gizmo === 'scale-sy' || inp.gizmo === 'scale-sz')
      ) {
        return true;
      }
    }
    return false;
  }, [def, values]);

  const handleSetBedMax = () => {
    if (!bedCheck) return;
    for (const inp of def.inputs) {
      if (!isCondVisible(inp)) continue;
      if (inp.type === 'length' && inp.gizmo && inp.gizmo !== 'scale-distance') {
        const cur = parsePluginLengthMm(values[inp.id]);
        if (cur === null) continue;
        const limit =
          inp.gizmo === 'x' ? bedCheck.matchedBedX : inp.gizmo === 'y' ? bedCheck.matchedBedY : bedCheck.bedZ;
        if (Math.abs(cur) > limit) {
          setValue(inp.id, formatUserLength((cur < 0 ? -1 : 1) * limit));
        }
      } else if (inp.type === 'number' && inp.gizmo === 'scale-factor') {
        const cur = Number(values[inp.id] ?? 1) || 1;
        const next = Math.max(0.01, Math.floor(cur * bedCheck.maxUniformScale * 1000) / 1000);
        setValue(inp.id, next);
      } else if (inp.type === 'number' && inp.gizmo === 'scale-sx' && bedCheck.overflowX > 0.05 && bedCheck.spanX > 1e-6) {
        const cur = Number(values[inp.id] ?? 1) || 1;
        setValue(inp.id, Math.max(0.01, Math.floor(cur * (bedCheck.matchedBedX / bedCheck.spanX) * 1000) / 1000));
      } else if (inp.type === 'number' && inp.gizmo === 'scale-sy' && bedCheck.overflowY > 0.05 && bedCheck.spanY > 1e-6) {
        const cur = Number(values[inp.id] ?? 1) || 1;
        setValue(inp.id, Math.max(0.01, Math.floor(cur * (bedCheck.matchedBedY / bedCheck.spanY) * 1000) / 1000));
      } else if (inp.type === 'number' && inp.gizmo === 'scale-sz' && bedCheck.overflowZ > 0.05 && bedCheck.spanZ > 1e-6) {
        const cur = Number(values[inp.id] ?? 1) || 1;
        setValue(inp.id, Math.max(0.01, Math.floor(cur * (bedCheck.bedZ / bedCheck.spanZ) * 1000) / 1000));
      }
    }
  };

  useEffect(() => {
    const unsubs: (() => void)[] = [];
    for (const inp of def.inputs) {
      if (
        ((inp.type === 'length' || inp.type === 'angle' || inp.type === 'number') && inp.gizmo) ||
        (def.id === 'pattern-rect' && (inp.id === 'distance1' || inp.id === 'distance2' || inp.id === 'distance3')) ||
        (def.id === 'pattern-circ' && inp.id === 'angle') ||
        (def.id === 'pattern-path' && inp.id === 'distance') ||
        (def.id === 'sweep' && inp.id === 'distance') ||
        (def.id === 'revolve' && (inp.id === 'angle' || inp.id === 'angle2'))
      ) {
        unsubs.push(
          bindDraggedInput(`plugin-${inp.id}`, () => inputRefs.current[inp.id] ?? null),
        );
      }
    }
    if (def.id === 'loft') {
      unsubs.push(
        bindDraggedInput('plugin-loft-twist', () => {
          const idx = usePluginToolStore.getState().activeLoftSectionIndex;
          return idx !== null ? (loftTwistRefs.current[idx] ?? null) : null;
        }),
      );
    }
    return () => {
      for (const u of unsubs) u();
    };
  }, [def]);

  const isInputVisible = (i: PluginInputDef, depth = 0): boolean => {
    if (depth > 4) return true;
    if ('visibleWhen' in i && i.visibleWhen) {
      if (!matchesPluginCondition(i.visibleWhen, values)) return false;
      if (i.visibleWhen.inputId) {
        const parent = def.inputs.find((p) => p.id === i.visibleWhen!.inputId);
        if (parent && !isInputVisible(parent, depth + 1)) return false;
      }
    }
    return true;
  };
  const activeSketchId = useSketchStore((s) => s.sketchId);
  const hidePlaneInActiveSketch = def.kind === 'sketch' && Boolean(activeSketchId);
  const hasExplicitSection = (i: PluginInputDef): boolean =>
    'section' in i && typeof i.section === 'string' && i.section.length > 0;
  const tabSelectInputs = def.inputs.filter(
    (i) => i.type === 'select' && i.presentation === 'tabs' && isInputVisible(i),
  );
  const placementInputs = def.inputs.filter(
    (i) =>
      !hasExplicitSection(i) &&
      !(hidePlaneInActiveSketch && i.type === 'plane') &&
      (i.type === 'plane' || i.type === 'point' || i.type === 'pointPair' || i.type === 'axis' || i.type === 'path' || i.type === 'profile' || i.type === 'alignPick' || i.type === 'faces' || i.type === 'edges' || i.type === 'body' || i.type === 'bodies' || i.type === 'features') &&
      isInputVisible(i),
  );
  const explicitSectionInputs = def.inputs.filter(
    (i) =>
      hasExplicitSection(i) &&
      !(i.type === 'select' && i.presentation === 'tabs') &&
      !(isPhoneHorizontal && i.id === phoneHeaderInputId) &&
      isInputVisible(i),
  );
  const isWideSelect = (i: PluginInputDef): boolean => {
    if (i.type !== 'select' || i.presentation === 'tabs' || i.options.length > 4) return false;
    const totalChars = i.options.reduce((sum, o) => sum + o.label.length, 0);
    return i.options.length >= 3 || totalChars > 14;
  };
  const isPrePlacementOption = (i: PluginInputDef): boolean =>
    (i.type === 'select' || i.type === 'boolean') && i.presentation !== 'tabs';
  const inlineParamInputs = def.inputs.filter(
    (i) =>
      !hasExplicitSection(i) &&
      i.type !== 'plane' &&
      i.type !== 'point' &&
      i.type !== 'pointPair' &&
      i.type !== 'axis' &&
      i.type !== 'path' &&
      i.type !== 'profile' &&
      i.type !== 'alignPick' &&
      i.type !== 'faces' &&
      i.type !== 'edges' &&
      i.type !== 'body' &&
      i.type !== 'bodies' &&
      i.type !== 'features' &&
      !(i.type === 'select' && i.presentation === 'tabs') &&
      !(isPhoneHorizontal && i.id === phoneHeaderInputId) &&
      !isWideSelect(i) &&
      isInputVisible(i),
  );
  const prePlacementInlineInputs = inlineParamInputs.filter(isPrePlacementOption);
  const sectionSelectInputs = def.inputs.filter(
    (i) =>
      !hasExplicitSection(i) &&
      isWideSelect(i) &&
      !(isPhoneHorizontal && i.id === phoneHeaderInputId) &&
      isInputVisible(i),
  );
  const prePlacementSectionInputs = sectionSelectInputs.filter(isPrePlacementOption);
  const firstPlaneInput = placementInputs.find((i) => i.type === 'plane');
  const firstAxisInput = placementInputs.find((i) => i.type === 'axis');
  const firstPlaneVal = firstPlaneInput ? values[firstPlaneInput.id] : null;
  const hasActivePlane = Array.isArray(firstPlaneVal)
    ? firstPlaneVal.length > 0
    : Boolean(firstPlaneVal);
  const hasPointInput = placementInputs.some((i) => i.type === 'point');
  const hasCircleFootprint = placementInputs.some(
    (i) => i.type === 'point' && i.footprint && 'diameter' in i.footprint,
  );
  const drawingHelperLine = pickMode?.kind === 'helper-line';
  const placementComplete = placementInputs.every((i) => {
    if ('optional' in i && i.optional) return true;
    const v = values[i.id];
    if (i.type === 'faces' || i.type === 'edges' || i.type === 'bodies' || i.type === 'features') return Array.isArray(v) && v.length > 0;
    if (i.type === 'profile' && i.multiple) return Array.isArray(v) && v.length >= (def.id === 'loft' ? 2 : 1);
    if (i.type === 'plane' && Array.isArray(v)) return v.length > 0;
    return Boolean(v);
  });

  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    if (!firstPlaneInput) return;
    const prevValues = { ...values };
    const rawPrev = values[firstPlaneInput.id];
    const prevPlane = (Array.isArray(rawPrev) ? rawPrev[rawPrev.length - 1] : rawPrev) as
      | PluginPlaneValue
      | null
      | undefined;
    launchQuickPlane(kind, def.name, (planeId) => {
      const store = usePluginToolStore.getState();
      const nextPlane = resolveQuickPrimitivePlane(planeId) ?? prevPlane;
      if (nextPlane && nextPlane.kind !== 'sketchCurve') {
        store.restoreWithPlane(
          def.id,
          prevValues,
          firstPlaneInput.id,
          nextPlane as Parameters<typeof store.pickPlane>[0],
        );
      } else {
        store.open(def.id);
      }
    });
  };

  const renderParamField = (inp: PluginInputDef) => {
    switch (inp.type) {
      case 'length': {
        const val = String(values[inp.id] ?? inp.default ?? '20');
        const step = inp.step ?? 0.5;
        const stepLength = (delta: number) => {
          const parsed = Number.parseFloat(val.replace(',', '.'));
          const cur = Number.isFinite(parsed) ? parsed : 0;
          let next = roundStepValue(cur + delta, step);
          if (inp.min !== undefined) next = Math.max(inp.min, next);
          if (inp.max !== undefined) next = Math.min(inp.max, next);
          setValue(inp.id, String(next));
        };
        const targetBodyObj = values.target as PluginBodyValue | null | undefined;
        const clearanceProfile =
          inp.presets === 'clearance'
            ? resolveToolPrintContext(doc, targetBodyObj?.bodyId ?? null)?.profile ?? null
            : null;
        const hasFilament = clearanceProfile && profileMaterials(clearanceProfile).length > 0;
        const clearancePresets =
          inp.presets === 'clearance'
            ? hasFilament
              ? ([
                  ['Snug', clearanceProfile.material.clearanceSnugMm, `${clearanceProfile.material.name} snug (${clearanceProfile.material.clearanceSnugMm} mm)`],
                  ['Std', clearanceProfile.material.clearanceStandardMm, `${clearanceProfile.material.name} standard (${clearanceProfile.material.clearanceStandardMm} mm)`],
                  ['Loose', clearanceProfile.material.clearanceLooseMm, `${clearanceProfile.material.name} loose (${clearanceProfile.material.clearanceLooseMm} mm)`],
                ] as const)
              : ([
                  ['Snug', 0.15, 'Snug fit clearance (0.15 mm)'],
                  ['Std', 0.2, 'Standard fit clearance (0.2 mm)'],
                  ['Loose', 0.35, 'Loose fit clearance (0.35 mm)'],
                ] as const)
            : null;
        const isDisabled = Boolean(inp.disabledWhen && matchesPluginCondition(inp.disabledWhen, values));
        const inputBox = (
          <div
            style={{
              ...adaptiveFieldBoxStyle(hudCategory, hotField === inp.id, layout),
              ...(inp.stepper ? { paddingRight: 2 } : {}),
              ...(inp.hideLabel ? { flex: 1, minWidth: 0 } : {}),
              ...(isDisabled ? { opacity: 0.45 } : {}),
            }}
          >
            <VariableOfferInput
              ref={(el) => {
                inputRefs.current[inp.id] = el;
              }}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              disabled={isDisabled}
              aria-label={inp.label}
              value={val.replace(/\s*mm$/i, '')}
              onFocus={(e) => {
                setHotField(inp.id);
                if (inp.stepper) e.currentTarget.select();
                if (inp.gizmo) usePluginToolStore.getState().setActiveGizmoInputId(inp.id);
              }}
              onBlur={() => setHotField(null)}
              onKeyDown={(e) => {
                if (!inp.stepper) return;
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  stepLength(step);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  stepLength(-step);
                }
              }}
              onChange={(e) => setValue(inp.id, e.target.value)}
              style={adaptiveInputStyle(layout, inp.hideLabel ? 64 : 52, val.replace(/\s*mm$/i, ''))}
            />
            <LengthUnitLabel style={hudUnitStyle} />
            {inp.stepper ? (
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
                  aria-label={`Increase ${inp.label}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepLength(step)}
                  style={stepperBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Decrease ${inp.label}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepLength(-step)}
                  style={stepperBtnStyle}
                >
                  ▼
                </button>
              </div>
            ) : null}
          </div>
        );
        if (inp.hideLabel) {
          return <React.Fragment key={inp.id}>{inputBox}</React.Fragment>;
        }
        const fieldLabel =
          def.id === 'pattern-path' && inp.id === 'distance'
            ? (values.spacingType === 'spacing' ? 'Spacing' : 'Distance')
            : inp.label;
        return (
          <React.Fragment key={inp.id}>
            <HudField label={fieldLabel}>{inputBox}</HudField>
            {clearancePresets ? (
              <HudSegmented connected ariaLabel="Clearance presets">
                {clearancePresets.map(([label, mm, tip]) => {
                  const num = Number.parseFloat(val);
                  const isActive = Number.isFinite(num) && Math.abs(num - mm) < 1e-4;
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={isActive}
                      title={tip}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setValue(inp.id, String(mm))}
                      style={adaptiveModeBtnStyle(hudCategory, isActive, layout, {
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
            ) : null}
          </React.Fragment>
        );
      }

      case 'angle': {
        const val = String(values[inp.id] ?? inp.default ?? '0');
        const step = inp.step ?? 5;
        const stepAngle = (delta: number) => {
          const parsed = Number.parseFloat(val.replace(',', '.'));
          const cur = Number.isFinite(parsed) ? parsed : 0;
          let next = roundStepValue(cur + delta, step);
          if (inp.min !== undefined) next = Math.max(inp.min, next);
          if (inp.max !== undefined) next = Math.min(inp.max, next);
          setValue(inp.id, String(next));
        };
        return (
          <HudField key={inp.id} label={inp.label}>
            <div style={{ ...adaptiveFieldBoxStyle(hudCategory, hotField === inp.id, layout), paddingRight: 2 }}>
              <VariableOfferInput
                ref={(el) => {
                  inputRefs.current[inp.id] = el;
                }}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                value={val}
                onFocus={() => setHotField(inp.id)}
                onBlur={() => setHotField(null)}
                onChange={(e) => setValue(inp.id, e.target.value)}
                style={{
                  ...adaptiveInputStyle(layout, 36, val),
                  width: 36,
                  minWidth: 32,
                }}
              />
              <span style={{ ...hudUnitStyle, paddingRight: 3 }}>°</span>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 1,
                  marginLeft: 1,
                  flexShrink: 0,
                }}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Increase ${inp.label}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepAngle(step)}
                  style={stepperBtnStyle}
                >
                  ▲
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Decrease ${inp.label}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => stepAngle(-step)}
                  style={stepperBtnStyle}
                >
                  ▼
                </button>
              </div>
            </div>
          </HudField>
        );
      }

      case 'number': {
        const num = Number(values[inp.id] ?? inp.default ?? 0);
        const safeNum = Number.isFinite(num) ? num : inp.default;
        if (inp.presentation === 'stepper') {
          const stepper = (
            <HudQtyStepper
              key={inp.id}
              value={String(safeNum)}
              min={inp.min ?? 1}
              max={inp.max ?? 100}
              ariaLabel={inp.label}
              title={inp.label}
              onChange={(v) => {
                const parsed = Number.parseInt(v, 10);
                setValue(inp.id, Number.isFinite(parsed) ? parsed : inp.default);
              }}
            />
          );
          if (inp.hideLabel) return stepper;
          return (
            <HudField key={inp.id} label={inp.label}>
              {stepper}
            </HudField>
          );
        }
        if (inp.presentation === 'slider') {
          const minV = inp.min ?? 0;
          const maxV = inp.max ?? 1;
          const stepV = inp.step ?? 0.005;
          const pct = Math.round(((safeNum - minV) / Math.max(1e-6, maxV - minV)) * 100);
          return (
            <HudField key={inp.id} label={inp.label}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  width: isVertical ? '100%' : 120,
                }}
              >
                <input
                  type="range"
                  min={minV}
                  max={maxV}
                  step={stepV}
                  value={safeNum}
                  aria-label={inp.label}
                  onChange={(e) => setValue(inp.id, Number(e.target.value))}
                  style={{
                    ...(isVertical ? { flex: '1 1 0%', width: 0, minWidth: 40 } : { width: 110, maxWidth: 130 }),
                    accentColor: hudAccent(hudCategory),
                    cursor: 'pointer',
                  }}
                />
                <span
                  style={{
                    fontSize: 11,
                    color: cssVar('text-muted'),
                    minWidth: 32,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {pct}%
                </span>
              </div>
            </HudField>
          );
        }
        return (
          <HudField key={inp.id} label={inp.label}>
            <PluginNumberStepper
              input={inp}
              value={safeNum}
              category={hudCategory}
              inputRef={(el) => {
                inputRefs.current[inp.id] = el;
              }}
              onChange={(next) => setValue(inp.id, next)}
            />
          </HudField>
        );
      }

      case 'axis': {
        const ax = values[inp.id] as PluginAxisValue | null | undefined;
        const has = Boolean(ax && Array.isArray(ax.direction));
        const isActive = pickMode?.kind === 'axis' && pickMode.inputId === inp.id;
        const axLabel = has
          ? ax!.kind === 'datum' && ax!.datum
            ? `${ax!.datum.toUpperCase()} Axis`
            : (ax!.label || 'Axis')
          : isActive
            ? 'Pick edge / line…'
            : inp.label;
        const stepEl = (
          <HudSteps ariaLabel={inp.label}>
            <span
              data-step-state={has ? 'done' : isActive ? 'active' : 'missing'}
              style={hudStepSegmentStateStyle(hudCategory, isActive, has, false, isVertical)}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => usePluginToolStore.getState().startPickingAxis(inp.id)}
                aria-pressed={isActive}
                title={inp.description || 'Pick any linear edge, face, sketch line, or Origin axis'}
                style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
              >
                <HudStepBadge step={inp.stepNumber ?? 2} active={isActive} done={has} />
                <HudStepLabelValue label={inp.label} value={has ? axLabel : null} isVertical={isVertical} />
              </button>
              {has ? (
                <button
                  type="button"
                  aria-label={`Clear ${inp.label}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    usePluginToolStore.getState().clearAxis(inp.id);
                  }}
                  style={clearStepBtnStyle}
                >
                  ×
                </button>
              ) : null}
            </span>
          </HudSteps>
        );
        if (!inp.showOriginToggle) {
          if (def.id === 'pattern-rect' && inp.id === 'axis2Dir') {
            const hasAxis3 = Boolean(values.showAxis3);
            return (
              <div key={inp.id} style={{ display: 'flex', alignItems: 'center', gap: 5, width: isVertical ? '100%' : 'auto', minWidth: 0 }}>
                <div style={{ flex: 1, minWidth: 0 }}>{stepEl}</div>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setValue('showAxis3', !hasAxis3)}
                  aria-label={hasAxis3 ? 'Remove 3rd axis' : 'Add 3rd axis'}
                  aria-pressed={hasAxis3}
                  title={hasAxis3 ? 'Remove 3rd axis' : 'Add 3rd axis (3D grid)'}
                  style={{
                    width: isVertical ? 30 : 26,
                    height: isVertical ? 30 : 26,
                    padding: 0,
                    flexShrink: 0,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: 6,
                    border: `1px solid ${hasAxis3 ? cssVar(`palette-${hudCategory}`) : cssVar('border')}`,
                    background: hasAxis3
                      ? `color-mix(in srgb, ${cssVar(`palette-${hudCategory}`)} 16%, transparent)`
                      : cssVar('section-bg'),
                    color: hasAxis3 ? cssVar(`palette-${hudCategory}`) : cssVar('text-muted'),
                    fontSize: 15,
                    fontWeight: 600,
                    lineHeight: 1,
                    cursor: 'pointer',
                  }}
                >
                  {hasAxis3 ? '−' : '+'}
                </button>
              </div>
            );
          }
          return <React.Fragment key={inp.id}>{stepEl}</React.Fragment>;
        }
        return (
          <div key={inp.id} style={{ display: 'flex', alignItems: 'center', gap: 5, width: isVertical ? '100%' : 'auto', minWidth: 0 }}>
            <div style={{ flex: 1, minWidth: 0 }}>{stepEl}</div>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => usePluginToolStore.getState().toggleOriginPicker()}
              aria-label="Toggle Origin Axes"
              aria-pressed={showOriginPicker}
              title={showOriginPicker ? 'Hide Origin axes (X / Y / Z)' : 'Show Origin axes (X / Y / Z)'}
              style={{
                width: isVertical ? 30 : 26,
                height: isVertical ? 30 : 26,
                padding: 0,
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 6,
                border: `1px solid ${showOriginPicker ? cssVar(`palette-${hudCategory}`) : cssVar('border')}`,
                background: showOriginPicker
                  ? `color-mix(in srgb, ${cssVar(`palette-${hudCategory}`)} 16%, transparent)`
                  : cssVar('section-bg'),
                color: showOriginPicker ? cssVar(`palette-${hudCategory}`) : cssVar('text-muted'),
                cursor: 'pointer',
              }}
            >
              <OriginPickerMark size={15} />
            </button>
          </div>
        );
      }

      case 'pointPair': {
        const pp = values[inp.id] as PluginPointPairValue | null | undefined;
        const done = Boolean(pp?.start && pp?.end);
        const isActive = pickMode?.kind === 'pointPair' && pickMode.inputId === inp.id;
        const stage = isActive ? pickMode.stage : null;
        const endLbl =
          def.id === 'pattern-rect' && values.mode === 'first'
            ? 'Pick copy 2'
            : (inp.endLabel ?? 'Pick end');
        const ptLabel =
          stage === 'start'
            ? (inp.startLabel ?? 'Pick start')
            : stage === 'end'
              ? endLbl
              : done
                ? (inp.doneLabel ?? `${inp.label} set`)
                : inp.label;
        const ppStepEl = (
          <HudSteps key={inp.id} ariaLabel={inp.label}>
            <span
              data-step-state={done ? 'done' : isActive ? 'active' : 'missing'}
              style={hudStepSegmentStateStyle(hudCategory, isActive, done, false, isVertical)}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => usePluginToolStore.getState().startPickingPointPair(inp.id)}
                aria-pressed={isActive}
                style={hudStepHitStateBtnStyle(hudCategory, isActive, done)}
              >
                <HudStepBadge step={inp.stepNumber ?? 2} active={isActive} done={done} />
                <HudStepLabelValue label={inp.label} value={done ? ptLabel : null} isVertical={isVertical} />
              </button>
              {(pp?.start || pp?.end) ? (
                <button
                  type="button"
                  aria-label={`Clear ${inp.label}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    usePluginToolStore.getState().clearPointPair(inp.id);
                  }}
                  style={clearStepBtnStyle}
                >
                  ×
                </button>
              ) : null}
            </span>
          </HudSteps>
        );
        if (def.id === 'pattern-rect' && inp.id === 'axis2') {
          const hasAxis3 = Boolean(values.showAxis3);
          return (
            <div key={inp.id} style={{ display: 'flex', alignItems: 'center', gap: 5, width: isVertical ? '100%' : 'auto', minWidth: 0 }}>
              <div style={{ flex: 1, minWidth: 0 }}>{ppStepEl}</div>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setValue('showAxis3', !hasAxis3)}
                aria-label={hasAxis3 ? 'Remove 3rd axis' : 'Add 3rd axis'}
                aria-pressed={hasAxis3}
                title={hasAxis3 ? 'Remove 3rd axis' : 'Add 3rd axis (3D grid)'}
                style={{
                  width: isVertical ? 30 : 26,
                  height: isVertical ? 30 : 26,
                  padding: 0,
                  flexShrink: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 6,
                  border: `1px solid ${hasAxis3 ? cssVar(`palette-${hudCategory}`) : cssVar('border')}`,
                  background: hasAxis3
                    ? `color-mix(in srgb, ${cssVar(`palette-${hudCategory}`)} 16%, transparent)`
                    : cssVar('section-bg'),
                  color: hasAxis3 ? cssVar(`palette-${hudCategory}`) : cssVar('text-muted'),
                  fontSize: 15,
                  fontWeight: 600,
                  lineHeight: 1,
                  cursor: 'pointer',
                }}
              >
                {hasAxis3 ? '−' : '+'}
              </button>
            </div>
          );
        }
        return ppStepEl;
      }

      case 'text': {
        const val = String(values[inp.id] ?? inp.default ?? '');
        return (
          <HudField key={inp.id} label={inp.label}>
            <div style={adaptiveFieldBoxStyle(hudCategory, hotField === inp.id, layout)}>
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

      case 'color': {
        const raw = String(values[inp.id] ?? inp.default ?? '#18181b').trim();
        const hex = /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : '#18181b';
        const quickSwatches = ['#18181b', '#f5f5f5', '#dc2626', '#2563eb', '#16a34a', '#eab308'];
        return (
          <HudField key={inp.id} label={inp.label}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  height: 24,
                  padding: '0 6px 0 3px',
                  borderRadius: 5,
                  border: `1px solid ${cssVar('border-strong')}`,
                  background: cssVar('surface-subtle'),
                  cursor: 'pointer',
                }}
              >
                <span
                  style={{
                    width: 16,
                    height: 16,
                    borderRadius: 3,
                    background: hex,
                    border: '1px solid rgba(255,255,255,0.22)',
                    flexShrink: 0,
                  }}
                />
                <input
                  type="color"
                  aria-label={inp.label}
                  value={hex}
                  onChange={(e) => setValue(inp.id, e.target.value)}
                  style={{ position: 'absolute', opacity: 0, width: 1, height: 1, pointerEvents: 'none' }}
                />
                <span style={{ fontSize: 10.5, fontFamily: 'monospace', color: cssVar('text-muted') }}>
                  {hex.toUpperCase()}
                </span>
              </label>
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                {quickSwatches.map((sw) => (
                  <button
                    key={sw}
                    type="button"
                    title={sw}
                    aria-label={`${inp.label} ${sw}`}
                    onClick={() => setValue(inp.id, sw)}
                    style={{
                      width: 13,
                      height: 13,
                      padding: 0,
                      borderRadius: 3,
                      background: sw,
                      border:
                        hex.toLowerCase() === sw
                          ? `2px solid ${cssVar('accent')}`
                          : '1px solid rgba(255,255,255,0.24)',
                      cursor: 'pointer',
                    }}
                  />
                ))}
              </div>
            </div>
          </HudField>
        );
      }

      case 'boolean': {
        const checked = Boolean(values[inp.id] ?? inp.default);
        const isPathFlip = def.id === 'pattern-path' && inp.id === 'flip';
        const isRevolveFlip = def.id === 'revolve' && inp.id === 'flip';
        const isCompactToggle =
          (def.id === 'pattern-circ' && inp.id === 'flip') ||
          (def.id === 'pattern-rect' && inp.id === 'showAxis3') ||
          isPathFlip ||
          isRevolveFlip;
        const btnLabel =
          def.id === 'pattern-circ' && inp.id === 'flip'
            ? (checked ? 'CW' : 'CCW')
            : def.id === 'pattern-rect' && inp.id === 'showAxis3'
              ? (checked ? '−' : '+')
              : inp.label;
        if (inp.presentation === 'button') {
          const inlineCompact = !isVertical || isCompactToggle;
          const flipBtn = (
            <button
              key={inp.id}
              type="button"
              aria-pressed={isRevolveFlip ? undefined : checked}
              aria-label={inp.label}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setValue(inp.id, !checked)}
              title={
                def.id === 'pattern-rect' && inp.id === 'showAxis3'
                  ? checked
                    ? 'Remove 3rd axis'
                    : 'Add 3rd axis (3D grid)'
                  : isPathFlip
                    ? 'Reverse path direction'
                    : isRevolveFlip
                      ? values.span === 'two'
                        ? 'Swap angles'
                        : 'Flip direction'
                      : inp.description
              }
              style={adaptiveModeBtnStyle(hudCategory, isRevolveFlip ? false : checked, layout, {
                height: 26,
                ...(def.id === 'pattern-rect' && inp.id === 'showAxis3'
                  ? { width: 26, padding: 0, fontSize: 15, fontWeight: 600, flexShrink: 0 }
                  : isPathFlip
                    ? { width: isVertical ? 30 : 26, height: isVertical ? 30 : 26, padding: 0, flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }
                    : inlineCompact
                      ? { padding: '0 9px', flexShrink: 0 }
                      : { width: '100%' }),
              })}
            >
              {isPathFlip ? <FlipHorizontal2 size={14} /> : btnLabel}
            </button>
          );
          if (isRevolveFlip && values.span !== 'two') {
            const trimmed = String(values.angle ?? '90').trim();
            const numeric = parseFloat(trimmed);
            const accent = hudAccent(hudCategory);
            const presetSize = 26;
            return (
              <React.Fragment key={inp.id}>
                {flipBtn}
                {([180, 360] as const).map((preset) => {
                  const isAct = Number.isFinite(numeric) && Math.abs(Math.abs(numeric) - preset) < 0.01;
                  return (
                    <button
                      key={preset}
                      type="button"
                      aria-label={`Set angle to ${preset} degrees`}
                      aria-pressed={isAct}
                      title={preset === 180 ? 'Half revolve (180°)' : 'Full revolve (360°)'}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const neg = trimmed.startsWith('-');
                        setValue('angle', neg ? `-${preset}` : String(preset));
                      }}
                      style={{
                        width: presetSize,
                        height: presetSize,
                        boxSizing: 'border-box',
                        padding: 0,
                        borderRadius: 6,
                        border: `1px solid ${isAct ? accent : cssVar('border')}`,
                        background: isAct ? `color-mix(in srgb, ${accent} 18%, transparent)` : cssVar('section-bg'),
                        color: isAct ? accent : cssVar('text-muted'),
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer',
                        flexShrink: 0,
                      }}
                    >
                      {preset === 180 ? (
                        <svg width={15} height={15} viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M2.5 10.5A5.5 5.5 0 0 1 13.5 10.5Z"
                            fill="currentColor"
                            fillOpacity={0.22}
                            stroke="currentColor"
                            strokeWidth={1.4}
                            strokeLinejoin="round"
                          />
                        </svg>
                      ) : (
                        <svg width={15} height={15} viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <circle
                            cx="8"
                            cy="8"
                            r="5.2"
                            fill="currentColor"
                            fillOpacity={0.22}
                            stroke="currentColor"
                            strokeWidth={1.4}
                          />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </React.Fragment>
            );
          }
          return flipBtn;
        }
        if (def.id === 'loft' && inp.id === 'closed') {
          const secList = Array.isArray(values.sections) ? values.sections : [];
          return (
            <HudCheckbox
              key={inp.id}
              checked={checked}
              disabled={secList.length < 3}
              onChange={(next) => setValue(inp.id, next)}
              label={inp.label}
              title={inp.description}
            />
          );
        }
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
                    style={adaptiveModeBtnStyle(hudCategory, val === o.value, layout)}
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

  const firstPlacementIdx =
    placementInputs.length > 0 ? def.inputs.indexOf(placementInputs[0]!) : Infinity;
  const beforePlacementSectionInputs = explicitSectionInputs.filter(
    (i) => def.inputs.indexOf(i) < firstPlacementIdx,
  );
  const afterPlacementSectionInputs = explicitSectionInputs.filter(
    (i) => def.inputs.indexOf(i) >= firstPlacementIdx,
  );

  const renderExplicitSections = (sectionInputs: PluginInputDef[]) => {
    if (sectionInputs.length === 0) return null;
    const sectionOrder: string[] = [];
    const bySection = new Map<string, PluginInputDef[]>();
    for (const inp of sectionInputs) {
      const sec = 'section' in inp && inp.section ? inp.section : 'Parameters';
      if (!bySection.has(sec)) {
        sectionOrder.push(sec);
        bySection.set(sec, []);
      }
      bySection.get(sec)!.push(inp);
    }
    return sectionOrder.map((secName) => {
      const items = bySection.get(secName)!;
      const chunks: Array<{ row: string | null; items: PluginInputDef[] }> = [];
      for (const inp of items) {
        const rowKey = 'row' in inp && typeof inp.row === 'string' ? inp.row : null;
        const prev = chunks[chunks.length - 1];
        if (rowKey && prev && prev.row === rowKey) {
          prev.items.push(inp);
        } else {
          chunks.push({ row: rowKey, items: [inp] });
        }
      }
      return (
        <HudSection key={secName} title={secName} divided={isVertical}>
          {chunks.map((chunk, ci) => {
            if (chunk.items.length === 1 && chunk.items[0]!.type === 'select') {
              const sel = chunk.items[0]!;
              const val = String(values[sel.id] ?? sel.default ?? sel.options[0]?.value ?? '');
              let opts = sel.options;
              if (def.id === 'loft' && (sel.id === 'start' || sel.id === 'end')) {
                const secList = Array.isArray(values.sections) ? (values.sections as PluginProfileValue[]) : [];
                const endSec = sel.id === 'start' ? secList[0] : secList[secList.length - 1];
                const isClosedOrRuled = (Boolean(values.closed) && secList.length >= 3) || Boolean(values.ruled);
                opts = sel.options.filter((o) => {
                  if (o.value === 'free') return true;
                  if (isClosedOrRuled) return false;
                  if (o.value === 'tangent') return endSec?.kind === 'face';
                  return true;
                });
              }
              return (
                <HudSegmented key={sel.id} ariaLabel={sel.label} connected>
                  {opts.map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      aria-pressed={val === o.value}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setValue(sel.id, o.value)}
                      style={{
                        ...adaptiveModeBtnStyle(hudCategory, val === o.value, layout),
                        height: 26,
                        padding: '0 7px',
                        fontSize: 11.5,
                      }}
                    >
                      {o.label}
                    </button>
                  ))}
                </HudSegmented>
              );
            }
            if (chunk.row) {
              return (
                <div
                  key={`${chunk.row}-${ci}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: isVertical ? 'nowrap' : 'wrap',
                    flexShrink: 0,
                    gap: isVertical && chunk.items.length >= 2 ? 4 : 6,
                    width: isVertical ? '100%' : 'auto',
                    minWidth: 0,
                  }}
                >
                  {chunk.items.map(renderParamField)}
                </div>
              );
            }
            return (
              <React.Fragment key={`chunk-${ci}`}>
                {chunk.items.map(renderParamField)}
              </React.Fragment>
            );
          })}
        </HudSection>
      );
    });
  };

  return (
    <>
      {def.id === 'scale' && !usePluginToolStore.getState().editingId && !isPhoneHorizontal ? (
        <HudTabs
          ariaLabel="Scale or Calibrate"
          activeId="scale"
          tabs={SCALE_CALIBRATE_TABS}
          onChange={(id) => {
            if (id === 'calibrate') switchScaleToCalibrate(values);
          }}
        />
      ) : null}

      {!isPhoneHorizontal &&
        tabSelectInputs.map((inp) => {
          if (inp.type !== 'select') return null;
          const val = String(values[inp.id] ?? inp.default ?? inp.options[0]?.value ?? '');
          return (
            <HudTabs
              key={inp.id}
              ariaLabel={inp.label}
              activeId={val}
              onChange={(id) => setValue(inp.id, id)}
              tabs={inp.options.map((o) => ({ id: o.value, label: o.label }))}
            />
          );
        })}

      {renderExplicitSections(beforePlacementSectionInputs)}

      {placementInputs.length > 0 ? (
        <HudPair gap={5} fullWidthInVertical>
          <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
            {(() => {
              const stackStepsVertically = isVertical;
              const stepItems = placementInputs.map((inp, idx) => {
                const segBorder = !stackStepsVertically && idx > 0;
                const wrapStyle: React.CSSProperties = stackStepsVertically
                  ? {
                      display: 'inline-flex',
                      alignItems: 'center',
                      width: '100%',
                      minHeight: 28,
                      borderRadius: 6,
                      border: `1px solid ${cssVar('border')}`,
                      overflow: 'hidden',
                    }
                  : {};
                if (inp.type === 'plane') {
                  const rawPlane = values[inp.id];
                  const planeList = Array.isArray(rawPlane)
                    ? (rawPlane as PluginPlaneValue[])
                    : rawPlane
                      ? [rawPlane as PluginPlaneValue]
                      : [];
                  const has = planeList.length > 0;
                  const isActive = pickMode?.kind === 'plane' && pickMode.inputId === inp.id;
                  const stepLabel =
                    planeList.length === 0
                      ? inp.label
                      : planeList.length === 1
                        ? planeLabel(planeList[0], inp.label)
                        : `${planeList.length} tools`;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : 'active'}
                      style={{ ...hudStepSegmentStateStyle(hudCategory, isActive, has, segBorder, isVertical), ...wrapStyle }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => startPickingPlane(inp.id)}
                        aria-pressed={isActive}
                        title={inp.description || inp.label}
                        style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? stepLabel : null} isVertical={isVertical} />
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
                if (inp.type === 'bodies') {
                  const list = Array.isArray(values[inp.id])
                    ? (values[inp.id] as PluginBodyValue[])
                    : [];
                  const has = list.length > 0;
                  const isActive = pickMode?.kind === 'bodies' && pickMode.inputId === inp.id;
                  const bodiesText = has
                    ? list.length === 1
                      ? (doc.bodies[list[0]!.bodyId]?.name ?? '1 body')
                      : `${list.length} bodies`
                    : inp.label;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : 'active'}
                      style={{
                        ...hudStepSegmentStateStyle(
                          hudCategory,
                          isActive,
                          has,
                          segBorder,
                          isVertical,
                        ),
                        ...wrapStyle,
                      }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => startPickingBodies(inp.id)}
                        aria-pressed={isActive}
                        style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? bodiesText : null} isVertical={isVertical} />
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => clearBodies(inp.id)}
                          style={clearStepBtnStyle}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  );
                }
                if (inp.type === 'features') {
                  const list = Array.isArray(values[inp.id]) ? (values[inp.id] as string[]) : [];
                  const has = list.length > 0;
                  const isActive = pickMode?.kind === 'features' && pickMode.inputId === inp.id;
                  const featText = has
                    ? list.length === 1
                      ? (doc.features.find((f) => f.id === list[0])?.name ?? '1 feature')
                      : `${list.length} features`
                    : inp.label;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : 'active'}
                      style={{
                        ...hudStepSegmentStateStyle(
                          hudCategory,
                          isActive,
                          has,
                          segBorder,
                          isVertical,
                        ),
                        ...wrapStyle,
                      }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => startPickingFeatures(inp.id)}
                        aria-pressed={isActive}
                        style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? featText : null} isVertical={isVertical} />
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => clearFeatures(inp.id)}
                          style={clearStepBtnStyle}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  );
                }
                if (inp.type === 'body') {
                  const b = values[inp.id] as PluginBodyValue | null | undefined;
                  const has = Boolean(b?.bodyId);
                  const isActive = pickMode?.kind === 'body' && pickMode.inputId === inp.id;
                  const bodyLabel = has
                    ? (doc.bodies[b!.bodyId]?.name ?? 'Body')
                    : `Pick ${inp.label}`;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : 'active'}
                      style={{
                        ...hudStepSegmentStateStyle(
                          def.category === 'Solid' ? 'solid' : 'primitives',
                          isActive,
                          has,
                          segBorder,
                          isVertical,
                        ),
                        ...wrapStyle,
                      }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => startPickingBody(inp.id)}
                        aria-pressed={isActive}
                        style={hudStepHitStateBtnStyle(
                          def.category === 'Solid' ? 'solid' : 'primitives',
                          isActive,
                          has,
                        )}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? bodyLabel : null} isVertical={isVertical} />
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => clearBody(inp.id)}
                          style={clearStepBtnStyle}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  );
                }
                if (inp.type === 'faces') {
                  const list = Array.isArray(values[inp.id])
                    ? (values[inp.id] as PluginFaceValue[])
                    : [];
                  const has = list.length > 0;
                  const isActive = pickMode?.kind === 'faces' && pickMode.inputId === inp.id;
                  const facesText = has
                    ? `${list.length} ${list.length === 1 ? 'face' : 'faces'}`
                    : inp.label;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : 'active'}
                      style={{
                        ...hudStepSegmentStateStyle(
                          def.category === 'Solid' ? 'solid' : 'primitives',
                          isActive,
                          has,
                          segBorder,
                          isVertical,
                        ),
                        ...wrapStyle,
                      }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => startPickingFaces(inp.id, inp.sameBody)}
                        aria-pressed={isActive}
                        title={inp.description || inp.label}
                        style={hudStepHitStateBtnStyle(
                          def.category === 'Solid' ? 'solid' : 'primitives',
                          isActive,
                          has,
                        )}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? facesText : null} isVertical={isVertical} />
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => clearFaces(inp.id)}
                          style={clearStepBtnStyle}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  );
                }
                if (inp.type === 'edges') {
                  const list = Array.isArray(values[inp.id])
                    ? (values[inp.id] as PluginEdgeValue[])
                    : [];
                  const has = list.length > 0;
                  const isActive = pickMode?.kind === 'edges' && pickMode.inputId === inp.id;
                  const edgesText = has
                    ? `${list.length} ${list.length === 1 ? 'edge' : 'edges'}`
                    : inp.label;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : 'active'}
                      style={{ ...hudStepSegmentStateStyle(hudCategory, isActive, has, segBorder, isVertical), ...wrapStyle }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => startPickingEdges(inp.id)}
                        aria-pressed={isActive}
                        title={inp.description || inp.label}
                        style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? edgesText : null} isVertical={isVertical} />
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => clearEdges(inp.id)}
                          style={clearStepBtnStyle}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  );
                }
                if (inp.type === 'axis') {
                  const ax = values[inp.id] as PluginAxisValue | null | undefined;
                  const has = Boolean(ax && Array.isArray(ax.direction));
                  const isActive = pickMode?.kind === 'axis' && pickMode.inputId === inp.id;
                  const axText = has
                    ? ax!.kind === 'datum' && ax!.datum
                      ? `${ax!.datum.toUpperCase()} Axis`
                      : (ax!.label || 'Axis')
                    : inp.label;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : isActive ? 'active' : 'missing'}
                      style={{ ...hudStepSegmentStateStyle(hudCategory, isActive, has, segBorder, isVertical), ...wrapStyle }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => usePluginToolStore.getState().startPickingAxis(inp.id)}
                        aria-pressed={isActive}
                        title={inp.description || 'Pick any linear edge, face, sketch line, or Origin axis'}
                        style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? axText : null} isVertical={isVertical} />
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => usePluginToolStore.getState().clearAxis(inp.id)}
                          style={clearStepBtnStyle}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  );
                }
                if (inp.type === 'profile') {
                  const rawProf = values[inp.id];
                  const profList = Array.isArray(rawProf)
                    ? (rawProf as PluginProfileValue[])
                    : rawProf
                      ? [rawProf as PluginProfileValue]
                      : [];
                  const isLoft = def.id === 'loft';
                  const has = isLoft ? profList.length >= 2 : profList.length > 0;
                  const isActive = isLoft ? !has : pickMode?.kind === 'profile' && pickMode.inputId === inp.id;
                  const profText = isLoft
                    ? profList.length === 0
                      ? 'Select 2+ profiles'
                      : profList.length === 1
                        ? '1 profile — pick more'
                        : `${profList.length} profiles`
                    : has
                      ? inp.multiple
                        ? profList.length === 1 && profList[0]!.kind === 'face'
                          ? 'Face'
                          : profList.length === 1
                            ? '1 profile'
                            : `${profList.length} profiles`
                        : (profList[0]!.label || 'Profile')
                      : `Select ${inp.label}`;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : isActive ? 'active' : 'missing'}
                      style={{ ...hudStepSegmentStateStyle(hudCategory, isActive, has, segBorder, isVertical), ...wrapStyle }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => usePluginToolStore.getState().startPickingProfile(inp.id)}
                        aria-pressed={isActive}
                        aria-required={!has ? true : undefined}
                        style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? profText : null} emptyText={profText} isVertical={isVertical} />
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            usePluginToolStore.getState().clearProfile(inp.id);
                          }}
                          style={clearStepBtnStyle}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  );
                }
                if (inp.type === 'alignPick') {
                  const pick = values[inp.id] as { label?: string } | null | undefined;
                  const has = Boolean(pick);
                  const isActive = pickMode?.kind === 'alignPick' && pickMode.inputId === inp.id;
                  const labelText = pick?.label || inp.label;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : isActive ? 'active' : 'missing'}
                      style={{ ...hudStepSegmentStateStyle(hudCategory, isActive, has, segBorder, isVertical), ...wrapStyle }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => usePluginToolStore.getState().startPickingAlign(inp.id)}
                        aria-pressed={isActive}
                        style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
                        title={inp.description || inp.label}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? labelText : null} isVertical={isVertical} />
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            usePluginToolStore.getState().clearAlignPick(inp.id);
                          }}
                          style={clearStepBtnStyle}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  );
                }
                if (inp.type === 'path') {
                  const pathVal = values[inp.id] as PluginPathValue | null | undefined;
                  const has = Boolean(pathVal);
                  const isActive = pickMode?.kind === 'path' && pickMode.inputId === inp.id;
                  const pathText = has
                    ? (() => {
                        const kindLabel =
                          pathVal!.kind === 'sketch'
                            ? pathVal!.itemIds && pathVal!.itemIds.length > 1
                              ? `${pathVal!.itemIds.length} curves`
                              : 'Sketch'
                            : pathVal!.edgeNames && pathVal!.edgeNames.length > 1
                              ? `${pathVal!.edgeNames.length} edges`
                              : 'Edge';
                        if (def.id === 'pattern-path' && Array.isArray(pathVal!.points) && pathVal!.points.length >= 2) {
                          const len = Math.round(pathPolylineLength(pathVal!.points, Boolean(pathVal!.closed)) * 10) / 10;
                          return `${kindLabel} · ${len}mm`;
                        }
                        return kindLabel;
                      })()
                    : `Pick ${inp.label}`;
                  return (
                    <span
                      key={inp.id}
                      data-step-state={has ? 'done' : isActive ? 'active' : 'missing'}
                      style={{ ...hudStepSegmentStateStyle(hudCategory, isActive, has, segBorder, isVertical), ...wrapStyle }}
                    >
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => startPickingPath(inp.id)}
                        aria-pressed={isActive}
                        style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
                      >
                        <HudStepBadge step={idx + 1} active={isActive} done={has} />
                        <HudStepLabelValue label={inp.label} value={has ? pathText : null} emptyText={pathText} isVertical={isVertical} />
                      </button>
                      {has ? (
                        <button
                          type="button"
                          aria-label={`Clear ${inp.label}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            clearPath(inp.id);
                          }}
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
                  ? inp.type === 'point' && !inp.on
                    ? `${formatSketchMm(pt.point[0])}, ${formatSketchMm(pt.point[1])}, ${formatSketchMm(pt.point[2])}`
                    : `${formatSketchMm(pt.uv[0])}, ${formatSketchMm(pt.uv[1])}`
                  : inp.label;
                return (
                  <span
                    key={inp.id}
                    data-step-state={has ? 'done' : isActive ? 'active' : 'missing'}
                    style={{
                      ...hudStepSegmentStateStyle(hudCategory, isActive, has, segBorder, isVertical),
                      ...wrapStyle,
                    }}
                  >
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => startPickingPoint(inp.id, inp.type === 'point' ? inp.on : undefined)}
                      aria-pressed={isActive}
                      style={hudStepHitStateBtnStyle(hudCategory, isActive, has)}
                    >
                      <HudStepBadge step={idx + 1} active={isActive} done={has} />
                      <HudStepLabelValue label={inp.label} value={has ? ptText : null} isVertical={isVertical} />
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
              });
              if (stackStepsVertically) {
                return (
                  <div
                    role="group"
                    aria-label={`${def.name} placement steps`}
                    style={{ display: 'flex', flexDirection: 'column', gap: 5, width: '100%' }}
                  >
                    {stepItems}
                  </div>
                );
              }
              return <HudSteps ariaLabel={`${def.name} placement steps`}>{stepItems}</HudSteps>;
            })()}
          </div>
          {firstPlaneInput && def.kind !== 'sketch' ? <QuickPlaneButton toolLabel={def.name} onLaunch={handleQuickPlane} /> : null}
          {(firstPlaneInput && def.inputs[0]?.type !== 'plane') || firstAxisInput ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => usePluginToolStore.getState().toggleOriginPicker()}
              aria-label={firstAxisInput ? 'Toggle Origin Axes' : 'Toggle Origin Planes'}
              aria-pressed={showOriginPicker}
              title={
                firstAxisInput
                  ? showOriginPicker
                    ? 'Hide Origin axes (X / Y / Z)'
                    : 'Show Origin axes (X / Y / Z)'
                  : showOriginPicker
                    ? 'Hide Origin planes (XY / XZ / YZ)'
                    : 'Show Origin planes (XY / XZ / YZ)'
              }
              style={{
                width: isVertical ? 30 : 26,
                height: isVertical ? 30 : 26,
                padding: 0,
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 6,
                border: `1px solid ${showOriginPicker ? cssVar(`palette-${hudCategory}`) : cssVar('border')}`,
                background: showOriginPicker
                  ? `color-mix(in srgb, ${cssVar(`palette-${hudCategory}`)} 16%, transparent)`
                  : cssVar('section-bg'),
                color: showOriginPicker ? cssVar(`palette-${hudCategory}`) : cssVar('text-muted'),
                cursor: 'pointer',
              }}
            >
              <OriginPickerMark size={15} />
            </button>
          ) : null}
          {firstPlaneInput && hasPointInput && hasActivePlane ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => startHelperLine(firstPlaneInput.id)}
              aria-pressed={drawingHelperLine}
              title={
                drawingHelperLine
                  ? 'Cancel construction line (Esc)'
                  : helperLineCount > 0
                    ? `Draw another temporary construction line (${helperLineCount} active)`
                    : 'Draw a temporary construction line on this plane to snap to its midpoint or endpoints'
              }
              style={{
                width: isVertical ? 30 : 26,
                height: isVertical ? 30 : 26,
                padding: 0,
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 6,
                border: `1px solid ${drawingHelperLine ? cssVar('accent') : cssVar('border-strong')}`,
                background: drawingHelperLine ? 'rgba(243, 220, 162, 0.16)' : cssVar('surface-subtle'),
                color: drawingHelperLine ? cssVar('accent') : cssVar('text'),
                cursor: 'pointer',
              }}
            >
              <QuickLineIcon />
            </button>
          ) : null}
        </HudPair>
      ) : null}

      {drawingHelperLine ? (
        <div
          style={{
            fontSize: 11,
            color: cssVar('accent'),
            padding: '2px 2px 0',
          }}
        >
          {pickMode.startPoint
            ? 'Click end point for construction line (Esc to cancel)'
            : 'Click start point for construction line'}
        </div>
      ) : null}

      {hasCircleFootprint && (!placementComplete || pickMode?.kind === 'circle-footprint') ? (
        <HudSection title="Mode">
          <div role="group" aria-label="Circle mode" style={{ display: 'inline-flex', gap: 4 }}>
            <CircleModeIcon category="primitives" mode="center" on={circleMode === 'center'} onPick={() => setCircleMode('center')} />
            <CircleModeIcon category="primitives" mode="twoPoint" on={circleMode === 'twoPoint'} onPick={() => setCircleMode('twoPoint')} />
            <CircleModeIcon category="primitives" mode="threePoint" on={circleMode === 'threePoint'} onPick={() => setCircleMode('threePoint')} />
            <CircleModeIcon category="primitives" mode="twoTangent" on={circleMode === 'twoTangent'} onPick={() => setCircleMode('twoTangent')} />
            <CircleModeIcon category="primitives" mode="threeTangent" on={circleMode === 'threeTangent'} onPick={() => setCircleMode('threeTangent')} />
          </div>
          {circleMode === 'twoTangent' || circleMode === 'threeTangent' ? (
            <div style={{ fontSize: 11, color: cssVar('text-muted'), paddingTop: 2 }}>
              {(() => {
                const picked = pickMode?.kind === 'circle-footprint' ? pickMode.tangentCurves.length : 0;
                const needed = circleMode === 'twoTangent' ? 2 : 3;
                if (circleMode === 'twoTangent' && picked >= 2) return 'Click to set diameter';
                return `Pick ${needed} tangent edges (${picked}/${needed})`;
              })()}
            </div>
          ) : null}
        </HudSection>
      ) : null}

      {def.id === 'loft' && Array.isArray(values.sections) && (values.sections as PluginProfileValue[]).length > 0 ? (
        <div
          style={
            isVertical
              ? { display: 'flex', flexDirection: 'column', gap: 5 }
              : { display: 'flex', flexWrap: 'wrap', gap: 6, width: '100%' }
          }
        >
          {(values.sections as PluginProfileValue[]).map((item, idx, arr) => {
            const isAct = idx === activeLoftSectionIndex;
            const accent = hudAccent(hudCategory);
            return (
              <span
                key={`${item.kind}-${idx}-${item.loopKey ?? item.faceName ?? idx}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  height: 28,
                  borderRadius: 6,
                  border: `1px solid ${isAct ? accent : cssVar('border')}`,
                  background: isAct ? `color-mix(in srgb, ${accent} 12%, transparent)` : cssVar('section-bg'),
                  fontSize: 12,
                  whiteSpace: 'nowrap',
                  width: isVertical ? '100%' : undefined,
                  justifyContent: isVertical ? 'space-between' : undefined,
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', minWidth: 0, flex: isVertical ? 1 : undefined }}>
                  <button
                    type="button"
                    aria-label={`Move profile ${idx + 1} earlier`}
                    disabled={idx === 0}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => usePluginToolStore.getState().moveLoftSection(idx, -1)}
                    style={{ height: '100%', minWidth: 20, padding: '0 4px', border: 'none', background: 'transparent', color: 'inherit', fontSize: 13, cursor: 'pointer', opacity: idx === 0 ? 0.3 : 0.8 }}
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => usePluginToolStore.getState().setActiveLoftSection(idx)}
                    style={{
                      height: '100%',
                      padding: '0 4px',
                      border: 'none',
                      background: 'transparent',
                      color: isAct ? accent : 'inherit',
                      fontWeight: isAct ? 600 : 500,
                      fontSize: 12,
                      cursor: 'pointer',
                      flex: isVertical ? 1 : undefined,
                      textAlign: isVertical ? 'left' : 'center',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {idx + 1}. {item.label || 'Profile'}
                  </button>
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                  <label
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      height: 20,
                      margin: '0 2px',
                      padding: '0 4px 0 2px',
                      borderRadius: 4,
                      border: `1px solid ${hotField === `loft-twist-${idx}` ? accent : cssVar('border')}`,
                      background: cssVar('input-bg'),
                    }}
                  >
                    <VariableOfferInput
                      ref={(el) => {
                        loftTwistRefs.current[idx] = el;
                      }}
                      value={item.twist ?? '0'}
                      placeholder="0"
                      aria-label={`Profile ${idx + 1} twist angle`}
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                      onFocus={() => {
                        usePluginToolStore.getState().setActiveLoftSection(idx);
                        setHotField(`loft-twist-${idx}`);
                      }}
                      onBlur={() => setHotField((cur) => (cur === `loft-twist-${idx}` ? null : cur))}
                      onChange={(e) => usePluginToolStore.getState().setLoftSectionTwist(idx, e.target.value)}
                      style={{
                        width: 36,
                        height: '100%',
                        border: 'none',
                        background: 'transparent',
                        outline: 'none',
                        padding: '0 2px',
                        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                        fontSize: 11,
                        fontWeight: 500,
                        color: cssVar('text'),
                        textAlign: 'right',
                      }}
                    />
                    <span style={{ fontSize: 11, color: cssVar('text-muted'), userSelect: 'none' }}>°</span>
                  </label>
                  <button
                    type="button"
                    aria-label={`Move profile ${idx + 1} later`}
                    disabled={idx === arr.length - 1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => usePluginToolStore.getState().moveLoftSection(idx, 1)}
                    style={{ height: '100%', minWidth: 20, padding: '0 4px', border: 'none', background: 'transparent', color: 'inherit', fontSize: 13, cursor: 'pointer', opacity: idx === arr.length - 1 ? 0.3 : 0.8 }}
                  >
                    ›
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove profile ${idx + 1}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => usePluginToolStore.getState().removeLoftSection(idx)}
                    style={{ height: '100%', minWidth: 20, padding: '0 4px', border: 'none', background: 'transparent', color: 'inherit', fontSize: 13, cursor: 'pointer' }}
                  >
                    ×
                  </button>
                </span>
              </span>
            );
          })}
        </div>
      ) : null}

      {def.id === 'align' ? (() => {
        const ready = Boolean(values.from && values.to);
        const rawAngle = String(values.angle ?? '0');
        const angleNum = Number.parseFloat(rawAngle) || 0;
        const isFlip = Boolean(values.flip);
        const capturePos = values.capturePosition !== false;
        const stepAlignAngle = (delta: number) => {
          if (!ready) return;
          const next = Math.round((angleNum + delta) * 100) / 100;
          setValue('angle', String(Object.is(next, -0) ? 0 : next));
        };
        return (
          <>
            <HudField label="Angle">
              <label
                style={{
                  ...adaptiveFieldBoxStyle(hudCategory, hotField === 'angle', layout),
                  gap: 2,
                  paddingRight: 3,
                  opacity: ready ? 1 : 0.5,
                  ...(isVertical ? { flex: '1 1 0%', minWidth: 72 } : null),
                }}
                title="Rotation around the alignment axis"
              >
                <input
                  type="text"
                  inputMode="decimal"
                  disabled={!ready}
                  aria-label="Align angle"
                  value={rawAngle}
                  onFocus={() => setHotField('angle')}
                  onBlur={() => setHotField((cur) => (cur === 'angle' ? null : cur))}
                  onChange={(e) => setValue('angle', e.target.value)}
                  style={adaptiveInputStyle(layout, 48, rawAngle)}
                />
                <span style={hudUnitStyle}>°</span>
                <div style={{ display: 'inline-flex', flexDirection: 'column', gap: 1, flexShrink: 0, marginLeft: 2 }}>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!ready}
                    aria-label="Increase angle by 15 degrees"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => stepAlignAngle(15)}
                    style={stepperBtnStyle}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={!ready}
                    aria-label="Decrease angle by 15 degrees"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => stepAlignAngle(-15)}
                    style={stepperBtnStyle}
                  >
                    ▼
                  </button>
                </div>
              </label>
            </HudField>
            <HudSegmented connected ariaLabel="Align orientation">
              <button
                type="button"
                disabled={!ready}
                aria-pressed={isFlip}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setValue('flip', !isFlip)}
                style={{
                  ...adaptiveModeBtnStyle(hudCategory, isFlip, layout),
                  height: isVertical ? 28 : 26,
                  padding: '0 8px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  flex: 1,
                  opacity: ready ? 1 : 0.45,
                  cursor: ready ? 'pointer' : 'default',
                }}
                title="Flip orientation 180°"
              >
                <ArrowLeftRight size={13} />
                <span>Flip</span>
              </button>
              <button
                type="button"
                disabled={!ready}
                aria-pressed={angleNum % 360 !== 0}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => usePluginToolStore.getState().rotateAlign90()}
                style={{
                  ...adaptiveModeBtnStyle(hudCategory, angleNum % 360 !== 0, layout),
                  height: isVertical ? 28 : 26,
                  padding: '0 8px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  flex: 1,
                  opacity: ready ? 1 : 0.45,
                  cursor: ready ? 'pointer' : 'default',
                }}
                title="Rotate +90° around the alignment axis"
              >
                <RotateCw size={13} />
                <span>+90°</span>
              </button>
            </HudSegmented>
            {!usePluginToolStore.getState().editingId ? (
              <HudCheckbox
                checked={capturePos}
                onChange={(checked) => setValue('capturePosition', checked)}
                label="Capture Position"
                title="Record as a separate timeline feature (when unchecked, folds into the previous Move/Align on the same body)"
              />
            ) : null}
          </>
        );
      })() : null}

      {renderExplicitSections(afterPlacementSectionInputs)}

      {def.id !== 'align' ? (() => {
        const activeInline = placementComplete ? inlineParamInputs : prePlacementInlineInputs;
        const activeSections = placementComplete ? sectionSelectInputs : prePlacementSectionInputs;
        const firstInlineIdx = activeInline.length > 0 ? def.inputs.indexOf(activeInline[0]!) : Infinity;
        const beforeSections = activeSections.filter((s) => def.inputs.indexOf(s) < firstInlineIdx);
        const afterSections = activeSections.filter((s) => def.inputs.indexOf(s) >= firstInlineIdx);
        const renderSectionSelect = (inp: PluginInputDef) => {
          if (inp.type !== 'select') return null;
          const val = String(values[inp.id] ?? inp.default ?? inp.options[0]?.value ?? '');
          return (
            <HudSection key={inp.id} title={inp.label} divided={isVertical}>
              <HudSegmented ariaLabel={inp.label} connected>
                {inp.options.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    aria-pressed={val === o.value}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setValue(inp.id, o.value)}
                    style={{
                      ...adaptiveModeBtnStyle(hudCategory, val === o.value, layout),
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
        };
        return (
          <>
            {beforeSections.map(renderSectionSelect)}

            {activeInline.length > 0 ? (
              <HudSection title={placementComplete ? 'Parameters' : 'Options'} divided={isVertical}>
                <div
                  style={{
                    display: isVertical ? 'flex' : 'inline-flex',
                    flexDirection: isVertical ? 'column' : 'row',
                    flexWrap: isVertical ? 'nowrap' : 'wrap',
                    alignItems: isVertical ? 'stretch' : 'center',
                    gap: isVertical ? 6 : 6,
                    width: isVertical ? '100%' : 'auto',
                    minWidth: 0,
                  }}
                >
                  {activeInline.map(renderParamField)}
                </div>
              </HudSection>
            ) : null}

            {afterSections.map(renderSectionSelect)}
          </>
        );
      })() : null}

      {placementComplete && showMeshModeToggle ? (
        <HudSection title="Output">
          <HudSegmented ariaLabel="Output mode" connected>
            {(['brep', 'mesh'] as const).map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={renderMode === m}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setRenderMode(m)}
                title={
                  m === 'mesh'
                    ? 'Fast Mesh Mode — stays a zero-lag 3D mesh in the viewport (like Mesh Threads)'
                    : 'Exact NURBS B-Rep solid (supports Fillet, Shell, Combine, STEP)'
                }
                style={{
                  ...adaptiveModeBtnStyle(hudCategory, renderMode === m, layout),
                  height: isVertical ? 28 : 26,
                  padding: isVertical ? '0 8px' : '0 10px',
                  fontSize: isVertical ? 11 : 11.5,
                }}
              >
                {m === 'brep' ? 'B-Rep' : 'Mesh (Fast)'}
              </button>
            ))}
          </HudSegmented>
        </HudSection>
      ) : null}

      <BedOverflowBanner check={bedCheck} onSetMax={canSetBedMax ? handleSetBedMax : null} />

      {previewBusy && placementComplete ? (
        <span
          role="status"
          aria-label="Updating preview"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontSize: 11,
            color: cssVar('text-muted'),
            whiteSpace: 'nowrap',
          }}
        >
          <style>{`@keyframes gcad-plugin-spin { to { transform: rotate(360deg); } }`}</style>
          <span
            aria-hidden="true"
            style={{
              width: 11,
              height: 11,
              borderRadius: '50%',
              border: `2px solid ${cssVar('border-strong')}`,
              borderTopColor: cssVar(`palette-${hudCategory}`),
              animation: 'gcad-plugin-spin 0.75s linear infinite',
              flexShrink: 0,
            }}
          />
          <span>Updating preview…</span>
        </span>
      ) : null}

      {(() => {
        const canOk =
          placementComplete &&
          pickMode?.kind !== 'footprint' &&
          pickMode?.kind !== 'circle-footprint';
        return (
          <HudActions>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => usePluginToolStore.getState().close()}
              style={{
                marginRight: 'auto',
                height: isVertical ? 28 : 26,
                padding: '0 10px',
                borderRadius: 6,
                border: `1px solid ${cssVar('border')}`,
                background: cssVar('section-bg'),
                color: cssVar('text-muted'),
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
              title="Cancel (Esc)"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canOk}
              style={{
                ...hudCommitBtnStyle(hudCategory, !canOk),
                ...(isPhoneHorizontal ? { height: 26, padding: '0 11px' } : {}),
                ...(canOk ? {} : { opacity: 0.45, cursor: 'not-allowed' }),
              }}
              title={
                canOk
                  ? 'Apply (Enter)'
                  : def.id === 'loft'
                    ? 'Select at least 2 profiles first'
                    : 'Complete placement steps first'
              }
            >
              OK
            </button>
          </HudActions>
        );
      })()}
    </>
  );
}

export function PluginHud() {
  const active = usePluginToolStore((s) => s.active);
  const pluginId = usePluginToolStore((s) => s.pluginId);
  const editingId = usePluginToolStore((s) => s.editingId);
  const values = usePluginToolStore((s) => s.values);
  const pickMode = usePluginToolStore((s) => s.pickMode);
  const circleMode = usePluginToolStore((s) => s.circleMode);
  const helperLines = usePluginToolStore((s) => s.helperLines);
  const error = usePluginToolStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);
  const previewBusy = useKernelStore((s) => s.previewBusy);
  const [copiedError, setCopiedError] = useState(false);
  const setValue = usePluginToolStore((s) => s.setValue);
  const setCircleMode = usePluginToolStore((s) => s.setCircleMode);
  const startPickingPlane = usePluginToolStore((s) => s.startPickingPlane);
  const clearPlane = usePluginToolStore((s) => s.clearPlane);
  const startPickingPoint = usePluginToolStore((s) => s.startPickingPoint);
  const clearPoint = usePluginToolStore((s) => s.clearPoint);
  const startPickingFace = usePluginToolStore((s) => s.startPickingFace);
  const clearFace = usePluginToolStore((s) => s.clearFace);
  const startPickingFaces = usePluginToolStore((s) => s.startPickingFaces);
  const clearFaces = usePluginToolStore((s) => s.clearFaces);
  const startPickingEdges = usePluginToolStore((s) => s.startPickingEdges);
  const clearEdges = usePluginToolStore((s) => s.clearEdges);
  const startPickingBody = usePluginToolStore((s) => s.startPickingBody);
  const clearBody = usePluginToolStore((s) => s.clearBody);
  const startPickingBodies = usePluginToolStore((s) => s.startPickingBodies);
  const clearBodies = usePluginToolStore((s) => s.clearBodies);
  const startPickingFeatures = usePluginToolStore((s) => s.startPickingFeatures);
  const clearFeatures = usePluginToolStore((s) => s.clearFeatures);
  const startPickingPath = usePluginToolStore((s) => s.startPickingPath);
  const clearPath = usePluginToolStore((s) => s.clearPath);
  const startHelperLine = usePluginToolStore((s) => s.startHelperLine);
  const commit = usePluginToolStore((s) => s.commit);
  const close = usePluginToolStore((s) => s.close);

  const def = getActivePluginDef({ active, pluginId });
  if (!active || !def) return null;

  const needsWiderHud =
    def.inputs.filter(
      (i) =>
        i.type === 'plane' ||
        i.type === 'point' ||
        i.type === 'bodies' ||
        i.type === 'body' ||
        i.type === 'faces' ||
        i.type === 'face' ||
        i.type === 'edges' ||
        i.type === 'profile' ||
        i.type === 'axis' ||
        i.type === 'path' ||
        i.type === 'alignPick',
    ).length >= 2 ||
    def.inputs.some((i) => i.type === 'select' && i.options.length >= 3 && i.options.length <= 4);

  const isTopInputVisible = (i: PluginInputDef) =>
    !('visibleWhen' in i) || !i.visibleWhen || matchesPluginCondition(i.visibleWhen, values);

  const primaryTabInput =
    def.inputs.find((i) => i.type === 'select' && i.presentation === 'tabs' && isTopInputVisible(i)) ??
    def.inputs.find(
      (i) =>
        i.type === 'select' &&
        (i.id === 'operation' || i.id === 'mode' || i.id === 'type' || i.id === 'shape') &&
        i.options.length >= 2 &&
        i.options.length <= 4 &&
        isTopInputVisible(i),
    ) ??
    def.inputs.find(
      (i) => i.type === 'select' && i.options.length >= 2 && i.options.length <= 4 && isTopInputVisible(i),
    );
  const scaleCalibratePhoneTabs =
    def.id === 'scale' && !editingId ? (
      <HudTabs
        ariaLabel="Scale or Calibrate"
        activeId="scale"
        tabs={SCALE_CALIBRATE_TABS}
        onChange={(id) => {
          if (id === 'calibrate') switchScaleToCalibrate(values);
        }}
      />
    ) : undefined;
  const phoneHeaderSlot =
    scaleCalibratePhoneTabs ??
    (primaryTabInput && primaryTabInput.type === 'select' ? (
      <HudTabs
        ariaLabel={primaryTabInput.label}
        activeId={String(values[primaryTabInput.id] ?? primaryTabInput.default ?? primaryTabInput.options[0]?.value ?? '')}
        onChange={(id) => setValue(primaryTabInput.id, id)}
        tabs={primaryTabInput.options.map((o) => ({ id: o.value, label: o.label }))}
      />
    ) : undefined);

  const displayError = error ?? previewError;
  const copyErrorBtn = displayError ? (
    <button
      type="button"
      aria-label={copiedError ? 'Copied error' : 'Copy error'}
      title={copiedError ? 'Copied' : 'Copy error message'}
      onMouseDown={(e) => e.preventDefault()}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(displayError);
          setCopiedError(true);
          window.setTimeout(() => setCopiedError(false), 1200);
        } catch {
          setCopiedError(false);
        }
      }}
      style={{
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
      }}
    >
      {copiedError ? <Check size={12} strokeWidth={2.2} /> : <Copy size={12} strokeWidth={2} />}
    </button>
  ) : null;

  const hasNumericInputs = def.inputs.some(
    (i) => i.type === 'length' || i.type === 'angle' || i.type === 'number',
  );
  const shellCategory = pluginHudCategory(def);
  const shellEl = (
    <ToolHudShell
      category={shellCategory}
      toolId={`plugin-${def.id}`}
      title={editingId ? `Edit ${def.name}` : def.name}
      verticalWidth={needsWiderHud ? 256 : undefined}
      autoHeight
      hideNumpad={!hasNumericInputs}
      phoneHeaderSlot={phoneHeaderSlot}
      onSubmit={commit}
      onClose={close}
      onReset={!editingId ? () => usePluginToolStore.getState().open(def.id) : undefined}
      closeLabel="Cancel"
      error={displayError}
      errorActions={copyErrorBtn}
    >
      <PluginHudBody
        def={def}
        values={values}
        pickMode={pickMode}
        circleMode={circleMode}
        helperLineCount={helperLines.length}
        phoneHeaderInputId={primaryTabInput?.id ?? null}
        previewBusy={previewBusy}
        setValue={setValue}
        setCircleMode={setCircleMode}
        startPickingPlane={startPickingPlane}
        clearPlane={clearPlane}
        startPickingPoint={startPickingPoint}
        clearPoint={clearPoint}
        startPickingFace={startPickingFace}
        clearFace={clearFace}
        startPickingFaces={startPickingFaces}
        clearFaces={clearFaces}
        startPickingEdges={startPickingEdges}
        clearEdges={clearEdges}
        startPickingBody={startPickingBody}
        clearBody={clearBody}
        startPickingBodies={startPickingBodies}
        clearBodies={clearBodies}
        startPickingFeatures={startPickingFeatures}
        clearFeatures={clearFeatures}
        startPickingPath={startPickingPath}
        clearPath={clearPath}
        startHelperLine={startHelperLine}
      />
    </ToolHudShell>
  );
  if (def.color) {
    return (
      <div style={{ ['--gcad-palette-plugins' as string]: def.color, display: 'contents' }}>
        {shellEl}
      </div>
    );
  }
  return shellEl;
}
