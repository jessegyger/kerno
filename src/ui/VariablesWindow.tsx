/**
 * Variables window. Add, rename, edit expressions/units/comments, delete, and drag to reorder.
 * Uses the shared ToolHudShell floating/dockable window engine (8-way resize, theme chrome).
 */
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronDown, ChevronUp, GripVertical, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { registerPaletteAction } from './paletteActions';
import { useDocumentStore } from '../core/commands/store';
import { t as i18nT, useT } from '../i18n';
import type { Parameter, UnitKind } from '../core/document/types';
import { asExprString } from '../core/expressions/parameters';
import {
  contextForParameters,
  contextWithout,
  expressionIssue,
  orderedParameters,
  freeVariableName,
  variableValueLabel,
} from '../core/expressions/variables';
import { useKernelStore } from '../kernel/client';
import { cssVar } from './theme';
import { FxMark } from './marks';
import { ToolHudShell } from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { retargetOpenInputs } from './variableRename';
import { useVariablesWindow } from './variablesStore';
import { useDisplayLengthUnit } from './UnitLabel';
import {
  autoScaleStep,
  computeSliderRange,
  formatNumericExpr,
  parseSimpleNumericExpr,
  type SliderRange,
} from './variableSlider';

const UNITS: UnitKind[] = ['length', 'angle', 'count', 'scalar', 'boolean'];

function unitShortLabel(unit: UnitKind, displayLengthUnit: string): string {
  if (unit === 'length') return displayLengthUnit;
  if (unit === 'angle') return i18nT('ws.vars.unitDeg');
  if (unit === 'count') return i18nT('ws.vars.unitCount');
  if (unit === 'boolean') return i18nT('ws.vars.unitBool');
  return '—';
}

function VariablesFxIcon({ size = 14 }: { size?: number }) {
  return (
    <span style={{ display: 'inline-flex', color: cssVar('palette-analysis') }}>
      <FxMark size={size} />
    </span>
  );
}

registerPaletteAction({
  id: 'variables',
  label: 'Variables',
  section: 'Tools',
  keywords: ['variables', 'variable', 'parameters', 'parameter', 'fx', 'named'],
  icon: <VariablesFxIcon />,
  run: () => useVariablesWindow.getState().show(),
});

const ROW_GRID = '22px minmax(105px, 1fr) 62px minmax(185px, 1.95fr) minmax(72px, 0.7fr) minmax(86px, 0.95fr) 26px';

export function VariablesWindow() {
  const t = useT();
  const open = useVariablesWindow((s) => s.open);
  const focusNonce = useVariablesWindow((s) => s.focusNonce);
  const close = useVariablesWindow((s) => s.close);
  const parameters = useDocumentStore((s) => s.document.parameters);
  const docUnits = useDocumentStore((s) => s.document.units);
  const displayUnit = useDisplayLengthUnit();
  const units = useMemo(() => ({ ...docUnits, length: displayUnit }), [docUnits, displayUnit]);
  const rows = useMemo(() => orderedParameters(parameters), [parameters]);
  const ctx = useMemo(() => contextForParameters(parameters), [parameters]);
  const [error, setError] = useState<string | null>(null);
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [exprDrafts, setExprDrafts] = useState<Record<string, string>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [allSlidersOpen, setAllSlidersOpen] = useState(false);
  const [sliderOverrides, setSliderOverrides] = useState<Record<string, boolean>>({});
  const [dragSliderRanges, setDragSliderRanges] = useState<Record<string, SliderRange>>({});
  const [addName, setAddName] = useState('');
  const [addExpr, setAddExpr] = useState('');
  const [addUnit, setAddUnit] = useState<UnitKind>('length');
  const [addComment, setAddComment] = useState('');
  const [dragIds, setDragIds] = useState<string[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const addNameRef = useRef<HTMLInputElement>(null);
  const dragIdsRef = useRef<string[] | null>(null);
  const lastStepRef = useRef<Record<string, number>>({});
  const sliderUndoMarkRef = useRef<Record<string, number>>({});

  useLayoutEffect(() => {
    if (!open) return;
    const input = addNameRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [open, focusNonce]);

  if (!open) return null;

  const order = dragIds ?? rows.map((row) => row.id);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const shown = order.map((id) => byId.get(id)).filter((row): row is Parameter => !!row);

  const hasPendingChanges =
    shown.some((param) => {
      if (param.id in nameDrafts && nameDrafts[param.id] !== param.name) return true;
      if (param.id in exprDrafts && exprDrafts[param.id] !== asExprString(param.expr)) return true;
      if (param.id in commentDrafts && commentDrafts[param.id] !== (param.comment ?? '')) return true;
      return false;
    }) ||
    addName.trim().length > 0 ||
    addExpr.trim().length > 0;

  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const dispatch = (command: Parameters<ReturnType<typeof useDocumentStore.getState>['dispatch']>[0]) => {
    try {
      useDocumentStore.getState().dispatch(command);
      setError(null);
      return true;
    } catch (err) {
      fail(err);
      return false;
    }
  };

  const clearDraftKey = (setter: React.Dispatch<React.SetStateAction<Record<string, string>>>, id: string) => {
    setter((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const commitName = (param: Parameter, overrideText?: string): boolean => {
    const raw = overrideText ?? (param.id in nameDrafts ? nameDrafts[param.id] : param.name);
    const text = raw.trim();
    if (!text || text === param.name) {
      clearDraftKey(setNameDrafts, param.id);
      return true;
    }
    const latestParams = useDocumentStore.getState().document.parameters;
    const chosen = freeVariableName(text, latestParams, param.id);
    if ('error' in chosen) {
      setError(chosen.error);
      return false;
    }
    if (chosen.name === param.name) {
      clearDraftKey(setNameDrafts, param.id);
      return true;
    }
    const ok = dispatch({
      type: 'param.rename',
      version: 1,
      params: { id: param.id, name: chosen.name },
      meta: { source: 'ui', label: 'Rename Variable' },
    });
    if (ok) {
      clearDraftKey(setNameDrafts, param.id);
      retargetOpenInputs(param.name, chosen.name);
    }
    return ok;
  };

  const commitExpr = (param: Parameter, overrideText?: string): boolean => {
    const raw = overrideText ?? (param.id in exprDrafts ? exprDrafts[param.id] : asExprString(param.expr));
    const text = raw.trim();
    if (!text || text === asExprString(param.expr)) {
      clearDraftKey(setExprDrafts, param.id);
      return true;
    }
    const latestCtx = contextForParameters(useDocumentStore.getState().document.parameters);
    const issue = expressionIssue(text, contextWithout(latestCtx, param.name), param.unitKind);
    if (issue) {
      setError(issue);
      return false;
    }
    const ok = dispatch({
      type: 'param.set',
      version: 1,
      params: { id: param.id, name: param.name, expr: text, unitKind: param.unitKind, comment: param.comment },
      meta: { source: 'ui', label: 'Edit Variable' },
    });
    if (ok) clearDraftKey(setExprDrafts, param.id);
    return ok;
  };

  const commitUnit = (param: Parameter, nextUnit: UnitKind) => {
    if (nextUnit === param.unitKind) return;
    dispatch({
      type: 'param.set',
      version: 1,
      params: {
        id: param.id,
        name: param.name,
        expr: asExprString(param.expr),
        unitKind: nextUnit,
        comment: param.comment,
      },
      meta: { source: 'ui', label: 'Change Variable Unit' },
    });
  };

  const commitComment = (param: Parameter, overrideText?: string): boolean => {
    const raw = overrideText ?? (param.id in commentDrafts ? commentDrafts[param.id] : (param.comment ?? ''));
    const text = raw.trim();
    if (text === (param.comment ?? '').trim()) {
      clearDraftKey(setCommentDrafts, param.id);
      return true;
    }
    const ok = dispatch({
      type: 'param.set',
      version: 1,
      params: {
        id: param.id,
        name: param.name,
        expr: asExprString(param.expr),
        unitKind: param.unitKind,
        comment: text || undefined,
      },
      meta: { source: 'ui', label: 'Edit Variable Comment' },
    });
    if (ok) clearDraftKey(setCommentDrafts, param.id);
    return ok;
  };

  const addVariable = (): boolean => {
    const expr = addExpr.trim();
    const latestParams = useDocumentStore.getState().document.parameters;
    const chosen = freeVariableName(addName, latestParams);
    if ('error' in chosen) {
      setError(chosen.error);
      return false;
    }
    const name = chosen.name;
    const latestCtx = contextForParameters(latestParams);
    const issue = expressionIssue(expr, latestCtx, addUnit);
    if (issue) {
      setError(issue);
      return false;
    }
    const comment = addComment.trim();
    const ok = dispatch({
      type: 'param.set',
      version: 1,
      params: { name, expr, unitKind: addUnit, ...(comment ? { comment } : {}) },
      meta: { source: 'ui', label: 'Add Variable' },
    });
    if (!ok) return false;
    setAddName('');
    setAddExpr('');
    setAddComment('');
    requestAnimationFrame(() => {
      addNameRef.current?.focus();
    });
    return true;
  };

  const applyAllChanges = (): boolean => {
    setError(null);
    let allOk = true;
    for (const [id, text] of Object.entries(nameDrafts)) {
      const target = useDocumentStore.getState().document.parameters[id];
      if (target && !commitName(target, text)) allOk = false;
    }
    for (const [id, text] of Object.entries(exprDrafts)) {
      const target = useDocumentStore.getState().document.parameters[id];
      if (target && !commitExpr(target, text)) allOk = false;
    }
    for (const [id, text] of Object.entries(commentDrafts)) {
      const target = useDocumentStore.getState().document.parameters[id];
      if (target && !commitComment(target, text)) allOk = false;
    }
    if (addName.trim() || addExpr.trim()) {
      if (!addVariable()) allOk = false;
    }
    useKernelStore.getState().regenerate(useDocumentStore.getState().document);
    return allOk;
  };

  const confirmAndClose = () => {
    if (!applyAllChanges()) return;
    close();
  };

  const applyLiveNumericExpr = (param: Parameter, nextExpr: string, label: string) => {
    const latestParam = useDocumentStore.getState().document.parameters[param.id] ?? param;
    const ok = dispatch({
      type: 'param.set',
      version: 1,
      params: {
        id: latestParam.id,
        name: latestParam.name,
        expr: nextExpr,
        unitKind: latestParam.unitKind,
        comment: latestParam.comment,
      },
      meta: { source: 'ui', label },
    });
    if (ok) clearDraftKey(setExprDrafts, param.id);
  };

  const stepParam = (param: Parameter, direction: 1 | -1) => {
    const currentText = param.id in exprDrafts ? exprDrafts[param.id] : asExprString(param.expr);
    const parsed = parseSimpleNumericExpr(currentText, param.unitKind);
    if (!parsed) return;
    const step = autoScaleStep(parsed.value, param.unitKind, lastStepRef.current[param.id]);
    if (parsed.value !== 0) lastStepRef.current[param.id] = step;
    const nextVal = parsed.value + direction * step;
    const nextExpr = formatNumericExpr(nextVal, parsed.unitSuffix);
    applyLiveNumericExpr(param, nextExpr, 'Step Variable');
  };

  const beginSliderDrag = (param: Parameter, range: SliderRange) => {
    useKernelStore.getState().setVariableDragActive(true);
    setDragSliderRanges((prev) => (prev[param.id] ? prev : { ...prev, [param.id]: range }));
    if (sliderUndoMarkRef.current[param.id] === undefined) {
      sliderUndoMarkRef.current[param.id] = useDocumentStore.getState().undoStack.length;
    }
  };

  const updateSliderDrag = (param: Parameter, nextVal: number, unitSuffix: string, fallbackRange: SliderRange) => {
    if (sliderUndoMarkRef.current[param.id] === undefined) {
      sliderUndoMarkRef.current[param.id] = useDocumentStore.getState().undoStack.length;
    }
    setDragSliderRanges((prev) => (prev[param.id] ? prev : { ...prev, [param.id]: fallbackRange }));
    const nextExpr = formatNumericExpr(nextVal, unitSuffix);
    applyLiveNumericExpr(param, nextExpr, 'Slide Variable');
  };

  const endSliderDrag = (id: string) => {
    const mark = sliderUndoMarkRef.current[id];
    if (mark !== undefined) {
      delete sliderUndoMarkRef.current[id];
      useDocumentStore.getState().collapseUndoSince(mark, 'Slide Variable');
    }
    setDragSliderRanges((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      if (Object.keys(next).length === 0) {
        useKernelStore.getState().setVariableDragActive(false);
      }
      return next;
    });
  };

  const toggleAllSliders = () => {
    setAllSlidersOpen((prev) => !prev);
    setSliderOverrides({});
  };

  const toggleRowSlider = (id: string, currentlyOpen: boolean) => {
    setSliderOverrides((prev) => ({ ...prev, [id]: !currentlyOpen }));
  };

  const onGripPointerDown = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    event.preventDefault();
    event.stopPropagation();
    const rowsNow = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-var-id]') ?? []);
    const mids = rowsNow.map((row) => {
      const rect = row.getBoundingClientRect();
      return { id: row.dataset.varId ?? '', mid: rect.top + rect.height / 2 };
    });
    const move = (ev: PointerEvent) => {
      const others = mids.filter((row) => row.id && row.id !== id);
      let insert = 0;
      for (const row of others) {
        if (ev.clientY > row.mid) insert += 1;
      }
      const next = others.map((row) => row.id);
      next.splice(insert, 0, id);
      dragIdsRef.current = next;
      setDragIds(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const next = dragIdsRef.current;
      dragIdsRef.current = null;
      setDragIds(null);
      const current = Object.keys(useDocumentStore.getState().document.parameters);
      if (!next || next.join('|') === current.join('|')) return;
      dispatch({
        type: 'param.reorder',
        version: 1,
        params: { ids: next },
        meta: { source: 'ui', label: 'Reorder Variables' },
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  return (
    <ToolHudShell
      category="analysis"
      title={t('ws.vars.title', { count: shown.length })}
      toolId="variables"
      icon={<VariablesFxIcon />}
      as="div"
      verticalWidth={780}
      defaultHeight={440}
      minWidth={560}
      minHeight={220}
      variant="panel"
      onClose={close}
      closeLabel={t('ws.vars.closeLabel')}
      closeTitle={t('common.close')}
      error={error}
      dataTestId="variables-window"
    >
      <style>{`
        .kerno-var-slider {
          -webkit-appearance: none;
          appearance: none;
          width: 100%;
          height: 11px;
          margin: 2px 0 0;
          padding: 0;
          background: transparent;
          cursor: ew-resize;
        }
        .kerno-var-slider:focus {
          outline: none;
        }
        .kerno-var-slider::-webkit-slider-runnable-track {
          height: 3px;
          border-radius: 999px;
          background: var(--gcad-border-strong, rgba(255,255,255,0.22));
        }
        .kerno-var-slider::-webkit-slider-thumb {
          -webkit-appearance: none;
          appearance: none;
          width: 9px;
          height: 9px;
          margin-top: -3px;
          border-radius: 50%;
          background: var(--gcad-accent, #d4a84f);
          border: 1px solid var(--gcad-surface-solid, #1e1e1e);
          box-shadow: 0 0 0 1px var(--gcad-accent-border, transparent);
        }
        .kerno-var-slider::-moz-range-track {
          height: 3px;
          border-radius: 999px;
          background: var(--gcad-border-strong, rgba(255,255,255,0.22));
        }
        .kerno-var-slider::-moz-range-thumb {
          width: 9px;
          height: 9px;
          border-radius: 50%;
          background: var(--gcad-accent, #d4a84f);
          border: 1px solid var(--gcad-surface-solid, #1e1e1e);
        }
      `}</style>
      <div
        role="dialog"
        aria-label={t('ws.vars.ariaLabel')}
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          color: cssVar('text'),
        }}
      >
        {/* Top action & hint row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '4px 8px 6px',
            borderBottom: `1px solid ${cssVar('border')}`,
          }}
        >
          <span style={{ fontSize: 11, color: cssVar('text-muted') }}>
            {t('ws.vars.hintPrefix')} <code style={{ fontSize: 10.5 }}>if(cond; a; b)</code>, <code style={{ fontSize: 10.5 }}>min/max</code>, <code style={{ fontSize: 10.5 }}>and/or</code>, {t('ws.vars.hintSuffix')}
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
            <button
              type="button"
              aria-label={t('ws.vars.toggleAllSlidersAria')}
              aria-pressed={allSlidersOpen}
              title={allSlidersOpen ? t('ws.vars.hideAllSlidersTitle') : t('ws.vars.showAllSlidersTitle')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={toggleAllSliders}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                height: 22,
                padding: '0 8px',
                borderRadius: 5,
                border: `1px solid ${allSlidersOpen ? cssVar('accent-border-strong') : cssVar('border')}`,
                background: allSlidersOpen ? cssVar('accent-soft') : 'transparent',
                color: allSlidersOpen ? cssVar('accent') : cssVar('text-muted'),
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              <SlidersHorizontal size={11} />
              {t('ws.vars.sliders')}
            </button>
            <button
              type="button"
              aria-label={t('ws.vars.applyAria')}
              title={t('ws.vars.applyTitle')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={applyAllChanges}
              style={{
                height: 22,
                padding: '0 10px',
                borderRadius: 5,
                border: `1px solid ${hasPendingChanges ? cssVar('accent') : cssVar('border-strong')}`,
                background: hasPendingChanges ? cssVar('accent-soft') : 'transparent',
                color: hasPendingChanges ? cssVar('accent') : cssVar('text'),
                boxShadow: hasPendingChanges ? `0 0 8px ${cssVar('accent-soft')}` : undefined,
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('common.apply')}
            </button>
            <button
              type="button"
              aria-label={t('common.ok')}
              title={t('ws.vars.okTitle')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={confirmAndClose}
              style={{
                height: 22,
                padding: '0 11px',
                borderRadius: 5,
                border: `1px solid ${cssVar('accent-border-strong')}`,
                background: cssVar('accent-soft'),
                color: cssVar('accent'),
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('common.ok')}
            </button>
          </div>
        </div>

        {/* Column headers (Fusion 360 style: Name | Unit | Expression | Value | Comment) */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: ROW_GRID,
            gap: 6,
            alignItems: 'center',
            padding: '5px 8px',
            fontSize: 10.5,
            fontWeight: 600,
            letterSpacing: '0.02em',
            textTransform: 'uppercase',
            color: cssVar('text-muted'),
            borderBottom: `1px solid ${cssVar('border')}`,
            userSelect: 'none',
          }}
        >
          <span />
          <span>{t('ws.vars.colName')}</span>
          <span>{t('ws.vars.colUnit')}</span>
          <span>{t('ws.vars.colExpression')}</span>
          <span style={{ textAlign: 'right' }}>{t('ws.vars.colValue')}</span>
          <span>{t('ws.vars.colComments')}</span>
          <span />
        </div>

        <div ref={listRef} className="gcad-chrome-scroll" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '4px 8px' }}>
          {shown.length === 0 ? (
            <p style={{ margin: '10px 4px', fontSize: 12, color: cssVar('text-muted') }}>{t('ws.vars.empty')}</p>
          ) : (
            shown.map((param) => {
              const value = variableValueLabel(param, ctx, units);
              const savedExpr = asExprString(param.expr);
              const savedComment = param.comment ?? '';
              const name = param.id in nameDrafts ? nameDrafts[param.id] : param.name;
              const expr = param.id in exprDrafts ? exprDrafts[param.id] : savedExpr;
              const comment = param.id in commentDrafts ? commentDrafts[param.id] : savedComment;
              const nameDirty = param.id in nameDrafts && nameDrafts[param.id] !== param.name;
              const exprDirty = param.id in exprDrafts && exprDrafts[param.id] !== savedExpr;
              const commentDirty = param.id in commentDrafts && commentDrafts[param.id] !== savedComment;
              const unitOptions = UNITS.includes(param.unitKind) ? UNITS : [...UNITS, param.unitKind];
              const numeric = parseSimpleNumericExpr(expr, param.unitKind);
              const sliderOpen = sliderOverrides[param.id] ?? allSlidersOpen;
              const stepSize = numeric
                ? autoScaleStep(numeric.value, param.unitKind, lastStepRef.current[param.id])
                : 1;
              const sliderRange = numeric
                ? (dragSliderRanges[param.id] ?? computeSliderRange(numeric.value, param.unitKind))
                : null;
              const exprStyle: CSSProperties = value.error
                ? { ...fieldStyle, flex: 1, border: `1px solid ${cssVar('danger')}` }
                : exprDirty
                  ? { ...dirtyFieldStyle, flex: 1 }
                  : { ...fieldStyle, flex: 1 };

              return (
                <div
                  key={param.id}
                  data-var-id={param.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: ROW_GRID,
                    gap: 6,
                    alignItems: 'start',
                    padding: '2px 0',
                  }}
                >
                  <button
                    type="button"
                    aria-label={t('ws.vars.reorderAria', { name: param.name })}
                    title={t('ws.vars.dragToReorder')}
                    onPointerDown={(event) => onGripPointerDown(event, param.id)}
                    style={{ ...iconBtn, cursor: 'grab' }}
                  >
                    <GripVertical size={13} />
                  </button>
                  <input
                    aria-label={t('ws.vars.nameOfAria', { name: param.name })}
                    data-dirty={nameDirty ? 'true' : undefined}
                    value={name}
                    onChange={(event) =>
                      setNameDrafts((prev) => ({ ...prev, [param.id]: event.target.value }))
                    }
                    onBlur={() => {
                      if (nameDrafts[param.id] === param.name) clearDraftKey(setNameDrafts, param.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        commitName(param);
                      }
                    }}
                    style={nameDirty ? dirtyFieldStyle : fieldStyle}
                  />
                  <select
                    aria-label={t('ws.vars.unitOfAria', { name: param.name })}
                    value={param.unitKind}
                    onChange={(event) => commitUnit(param, event.target.value as UnitKind)}
                    style={selectStyle}
                  >
                    {unitOptions.map((u) => (
                      <option key={u} value={u}>
                        {unitShortLabel(u, displayUnit)}
                      </option>
                    ))}
                  </select>
                  <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 2, minWidth: 0 }}>
                      <VariableOfferInput
                        aria-label={t('ws.vars.exprOfAria', { name: param.name })}
                        data-dirty={exprDirty ? 'true' : undefined}
                        title={expr}
                        value={expr}
                        onChange={(event) =>
                          setExprDrafts((prev) => ({ ...prev, [param.id]: event.target.value }))
                        }
                        onBlur={() => {
                          if (exprDrafts[param.id] === savedExpr) clearDraftKey(setExprDrafts, param.id);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            commitExpr(param);
                          }
                        }}
                        style={exprStyle}
                      />
                      {numeric && (
                        <>
                          <div style={{ display: 'flex', flexDirection: 'column', height: 25, flexShrink: 0 }}>
                            <button
                              type="button"
                              aria-label={t('ws.vars.increaseAria', { name: param.name })}
                              title={`+${stepSize}`}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => stepParam(param, 1)}
                              style={stepBtnTop}
                            >
                              <ChevronUp size={10} />
                            </button>
                            <button
                              type="button"
                              aria-label={t('ws.vars.decreaseAria', { name: param.name })}
                              title={`-${stepSize}`}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => stepParam(param, -1)}
                              style={stepBtnBottom}
                            >
                              <ChevronDown size={10} />
                            </button>
                          </div>
                          <button
                            type="button"
                            aria-label={t('ws.vars.toggleSliderAria', { name: param.name })}
                            aria-pressed={sliderOpen}
                            title={sliderOpen ? t('ws.vars.hideSlider') : t('ws.vars.showSlider')}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => toggleRowSlider(param.id, sliderOpen)}
                            style={sliderOpen ? sliderToggleActiveBtn : sliderToggleBtn}
                          >
                            <SlidersHorizontal size={11} />
                          </button>
                        </>
                      )}
                    </div>
                    {numeric && sliderOpen && sliderRange && (
                      <input
                        type="range"
                        className="kerno-var-slider"
                        aria-label={t('ws.vars.sliderAria', { name: param.name })}
                        title={`${sliderRange.min} … ${sliderRange.max}`}
                        min={sliderRange.min}
                        max={sliderRange.max}
                        step={sliderRange.step}
                        value={numeric.value}
                        onPointerDown={() => beginSliderDrag(param, sliderRange)}
                        onChange={(event) =>
                          updateSliderDrag(param, Number(event.target.value), numeric.unitSuffix, sliderRange)
                        }
                        onPointerUp={() => endSliderDrag(param.id)}
                        onPointerCancel={() => endSliderDrag(param.id)}
                        onKeyUp={() => endSliderDrag(param.id)}
                        onBlur={() => endSliderDrag(param.id)}
                      />
                    )}
                  </div>
                  <span
                    aria-label={t('ws.vars.valueOfAria', { name: param.name })}
                    title={value.error ?? value.label}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'flex-end',
                      height: 25,
                      fontSize: 11.5,
                      fontVariantNumeric: 'tabular-nums',
                      textAlign: 'right',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      padding: '0 4px',
                      color: value.error ? cssVar('danger') : cssVar('text-muted'),
                    }}
                  >
                    {value.error ? t('common.error') : value.label}
                  </span>
                  <input
                    aria-label={t('ws.vars.commentForAria', { name: param.name })}
                    data-dirty={commentDirty ? 'true' : undefined}
                    placeholder="—"
                    value={comment}
                    onChange={(event) =>
                      setCommentDrafts((prev) => ({ ...prev, [param.id]: event.target.value }))
                    }
                    onBlur={() => {
                      if (commentDrafts[param.id] === savedComment) clearDraftKey(setCommentDrafts, param.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        commitComment(param);
                      }
                    }}
                    style={
                      commentDirty
                        ? { ...dirtyFieldStyle, color: cssVar('text') }
                        : { ...fieldStyle, color: cssVar('text-muted') }
                    }
                  />
                  <button
                    type="button"
                    aria-label={t('ws.vars.deleteAria', { name: param.name })}
                    title={t('common.delete')}
                    onClick={() =>
                      dispatch({
                        type: 'param.delete',
                        version: 1,
                        params: { id: param.id },
                        meta: { source: 'ui', label: 'Delete Variable' },
                      })
                    }
                    style={iconBtn}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Add new variable row */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            addVariable();
          }}
          style={{
            display: 'grid',
            gridTemplateColumns: ROW_GRID,
            gap: 6,
            alignItems: 'center',
            padding: '6px 8px',
            borderTop: `1px solid ${cssVar('border')}`,
          }}
        >
          <span />
          <input
            ref={addNameRef}
            aria-label={t('ws.vars.newNameAria')}
            placeholder={t('ws.vars.newNamePlaceholder')}
            value={addName}
            onChange={(event) => setAddName(event.target.value)}
            style={addName.trim() ? dirtyFieldStyle : fieldStyle}
          />
          <select aria-label={t('ws.vars.newUnitAria')} value={addUnit} onChange={(event) => setAddUnit(event.target.value as UnitKind)} style={selectStyle}>
            {UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {unitShortLabel(unit, displayUnit)}
              </option>
            ))}
          </select>
          <VariableOfferInput
            aria-label={t('ws.vars.newExprAria')}
            placeholder="10 mm"
            value={addExpr}
            onChange={(event) => setAddExpr(event.target.value)}
            style={addExpr.trim() ? dirtyFieldStyle : fieldStyle}
          />
          <span style={{ fontSize: 11, color: cssVar('text-disabled'), textAlign: 'right', padding: '0 4px' }}>{t('ws.vars.autoValue')}</span>
          <input
            aria-label={t('ws.vars.newCommentAria')}
            placeholder={t('ws.vars.newCommentPlaceholder')}
            value={addComment}
            onChange={(event) => setAddComment(event.target.value)}
            style={fieldStyle}
          />
          <button type="submit" aria-label={t('ws.vars.addVariable')} title={t('ws.vars.addVariable')} style={iconBtn}>
            <Plus size={14} />
          </button>
        </form>
      </div>
    </ToolHudShell>
  );
}

const iconBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 24,
  height: 25,
  padding: 0,
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: cssVar('text-muted'),
  cursor: 'pointer',
};

const fieldStyle: CSSProperties = {
  width: '100%',
  minWidth: 0,
  height: 25,
  padding: '0 6px',
  borderRadius: 5,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 11.5,
  transition: 'border-color 120ms ease, box-shadow 120ms ease',
};

const dirtyFieldStyle: CSSProperties = {
  ...fieldStyle,
  border: `1px solid ${cssVar('accent')}`,
  boxShadow: `0 0 0 2px ${cssVar('accent-soft')}, 0 0 8px ${cssVar('accent-soft')}`,
};

const selectStyle: CSSProperties = {
  width: '100%',
  minWidth: 0,
  height: 25,
  padding: '0 3px',
  borderRadius: 5,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 11,
};

const stepBtnBase: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 16,
  height: 12.5,
  padding: 0,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text-muted'),
  cursor: 'pointer',
  lineHeight: 1,
};

const stepBtnTop: CSSProperties = {
  ...stepBtnBase,
  borderRadius: '4px 4px 0 0',
  borderBottom: 'none',
};

const stepBtnBottom: CSSProperties = {
  ...stepBtnBase,
  borderRadius: '0 0 4px 4px',
};

const sliderToggleBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 21,
  height: 25,
  padding: 0,
  flexShrink: 0,
  borderRadius: 5,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text-muted'),
  cursor: 'pointer',
};

const sliderToggleActiveBtn: CSSProperties = {
  ...sliderToggleBtn,
  border: `1px solid ${cssVar('accent-border-strong')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
};
