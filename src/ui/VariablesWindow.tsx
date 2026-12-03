/**
 * Variables window. Add, rename, delete, and drag to reorder.
 * The window itself moves, resizes, and remembers where it was put.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { GripVertical, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { registerPaletteAction } from './paletteActions';
import { useDocumentStore } from '../core/commands/store';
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
import { VariableOfferInput } from './VariableOfferInput';
import {
  clampVariableWindow,
  defaultVariableWindow,
  readVariableWindow,
  resetVariableWindow,
  writeVariableWindow,
  type VariableWindowBox,
} from './variableWindow';
import { retargetOpenInputs } from './variableRename';
import { useVariablesWindow } from './variablesStore';
import { useDisplayLengthUnit } from './UnitLabel';

const UNITS: UnitKind[] = ['length', 'angle', 'count', 'scalar'];

function VariableMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.2 12.6 5.4 3.4h1.4L3.5 12.6H2.2Zm5.6-9.2 3.4 9.2H9.8l-.7-2H7.4l-.7 2H5.4l3.1-9.2h1.3Zm-1.5 5.6h2.3L9.4 6.2 8.3 9Z" fill="currentColor" />
    </svg>
  );
}

registerPaletteAction({
  id: 'variables',
  label: 'Variables',
  section: 'File',
  keywords: ['variables', 'variable', 'parameters', 'parameter', 'fx', 'named'],
  icon: <VariableMark />,
  run: () => useVariablesWindow.getState().show(),
});

function initialBox(): VariableWindowBox {
  if (typeof window === 'undefined') return defaultVariableWindow(1280, 800);
  return clampVariableWindow(
    readVariableWindow() ?? defaultVariableWindow(window.innerWidth, window.innerHeight),
    window.innerWidth,
    window.innerHeight,
  );
}

export function VariablesWindow() {
  const open = useVariablesWindow((s) => s.open);
  const focusNonce = useVariablesWindow((s) => s.focusNonce);
  const close = useVariablesWindow((s) => s.close);
  const parameters = useDocumentStore((s) => s.document.parameters);
  const docUnits = useDocumentStore((s) => s.document.units);
  const displayUnit = useDisplayLengthUnit();
  const units = useMemo(() => ({ ...docUnits, length: displayUnit }), [docUnits, displayUnit]);
  const rows = useMemo(() => orderedParameters(parameters), [parameters]);
  const ctx = useMemo(() => contextForParameters(parameters), [parameters]);
  const [box, setBox] = useState(initialBox);
  const [error, setError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<{ id: string; text: string } | null>(null);
  const [exprDraft, setExprDraft] = useState<{ id: string; text: string } | null>(null);
  const [addName, setAddName] = useState('');
  const [addExpr, setAddExpr] = useState('');
  const [addUnit, setAddUnit] = useState<UnitKind>('length');
  const [dragIds, setDragIds] = useState<string[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const addNameRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef(box);
  const dragIdsRef = useRef<string[] | null>(null);
  boxRef.current = box;

  useEffect(() => {
    const onResize = () => setBox((prev) => clampVariableWindow(prev, window.innerWidth, window.innerHeight));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => writeVariableWindow(boxRef.current), 250);
    return () => window.clearTimeout(id);
  }, [box]);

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

  const commitName = (param: Parameter) => {
    const text = (nameDraft?.id === param.id ? nameDraft.text : param.name).trim();
    setNameDraft(null);
    if (!text || text === param.name) return;
    const chosen = freeVariableName(text, parameters, param.id);
    if ('error' in chosen) {
      setError(chosen.error);
      return;
    }
    if (chosen.name === param.name) return;
    const ok = dispatch({
      type: 'param.rename',
      version: 1,
      params: { id: param.id, name: chosen.name },
      meta: { source: 'ui', label: 'Rename Variable' },
    });
    if (ok) retargetOpenInputs(param.name, chosen.name);
  };

  const commitExpr = (param: Parameter) => {
    const text = (exprDraft?.id === param.id ? exprDraft.text : asExprString(param.expr)).trim();
    if (!text || text === asExprString(param.expr)) {
      setExprDraft(null);
      return;
    }
    const issue = expressionIssue(text, contextWithout(ctx, param.name), param.unitKind);
    if (issue) {
      setError(issue);
      return;
    }
    const ok = dispatch({
      type: 'param.set',
      version: 1,
      params: { id: param.id, name: param.name, expr: text, unitKind: param.unitKind, comment: param.comment },
      meta: { source: 'ui', label: 'Edit Variable' },
    });
    if (ok) setExprDraft(null);
  };

  const addVariable = () => {
    const expr = addExpr.trim();
    const chosen = freeVariableName(addName, parameters);
    if ('error' in chosen) {
      setError(chosen.error);
      return;
    }
    const name = chosen.name;
    const issue = expressionIssue(expr, ctx, addUnit);
    if (issue) {
      setError(issue);
      return;
    }
    const ok = dispatch({
      type: 'param.set',
      version: 1,
      params: { name, expr, unitKind: addUnit },
      meta: { source: 'ui', label: 'Add Variable' },
    });
    if (!ok) return;
    setAddName('');
    setAddExpr('');
  };

  const applyVariables = () => {
    setError(null);
    if (nameDraft) {
      const target = useDocumentStore.getState().document.parameters[nameDraft.id];
      if (target) commitName(target);
    }
    if (exprDraft) {
      const target = useDocumentStore.getState().document.parameters[exprDraft.id];
      if (target) commitExpr(target);
    }
    if (addName.trim() || addExpr.trim()) {
      addVariable();
    }
    useKernelStore.getState().regenerate(useDocumentStore.getState().document);
  };

  const onTitlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = boxRef.current;
    const move = (ev: PointerEvent) => {
      setBox(
        clampVariableWindow(
          { ...origin, x: origin.x + ev.clientX - startX, y: origin.y + ev.clientY - startY },
          window.innerWidth,
          window.innerHeight,
        ),
      );
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onResizePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = boxRef.current;
    const move = (ev: PointerEvent) => {
      setBox(
        clampVariableWindow(
          { ...origin, width: origin.width + ev.clientX - startX, height: origin.height + ev.clientY - startY },
          window.innerWidth,
          window.innerHeight,
        ),
      );
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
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
    <section
      role="dialog"
      aria-label="Variables"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
      style={{
        position: 'fixed',
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
        zIndex: 160,
        display: 'flex',
        flexDirection: 'column',
        background: cssVar('chrome-inset'),
        border: `1px solid ${cssVar('border')}`,
        borderRadius: 10,
        boxShadow: cssVar('shadow'),
        color: cssVar('text'),
        overflow: 'hidden',
      }}
    >
      <header
        onPointerDown={onTitlePointerDown}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 8px 8px 12px',
          cursor: 'grab',
          userSelect: 'none',
          borderBottom: `1px solid ${cssVar('border')}`,
        }}
      >
        <strong style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>Variables</strong>
        <button
          type="button"
          aria-label="Apply variables"
          title="Apply variable changes and rebuild model"
          onMouseDown={(event) => event.preventDefault()}
          onClick={applyVariables}
          style={{
            height: 24,
            padding: '0 10px',
            borderRadius: 6,
            border: `1px solid ${cssVar('accent-border-strong')}`,
            background: cssVar('accent-soft'),
            color: cssVar('accent'),
            fontSize: 11.5,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          Apply
        </button>
        <button type="button" aria-label="Reset variables window" title="Reset place and size" onClick={() => setBox(resetVariableWindow(window.innerWidth, window.innerHeight))} style={iconBtn}>
          <RotateCcw size={14} />
        </button>
        <button type="button" aria-label="Close variables" title="Close" onClick={close} style={iconBtn}>
          <X size={14} />
        </button>
      </header>
      {error ? (
        <p role="alert" style={{ margin: 0, padding: '6px 12px', fontSize: 12, color: cssVar('danger') }}>
          {error}
        </p>
      ) : null}
      <div ref={listRef} style={{ flex: 1, overflow: 'auto', padding: 8 }}>
        {shown.length === 0 ? (
          <p style={{ margin: '8px 4px', fontSize: 12, color: cssVar('text-muted') }}>No variables yet.</p>
        ) : (
          shown.map((param) => {
            const value = variableValueLabel(param, ctx, units);
            const name = nameDraft?.id === param.id ? nameDraft.text : param.name;
            const expr = exprDraft?.id === param.id ? exprDraft.text : asExprString(param.expr);
            return (
              <div
                key={param.id}
                data-var-id={param.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '22px minmax(0, 1fr) minmax(0, 1.3fr) 28px',
                  gap: 6,
                  alignItems: 'center',
                  padding: '2px 0',
                }}
              >
                <button
                  type="button"
                  aria-label={`Reorder ${param.name}`}
                  title="Drag to reorder"
                  onPointerDown={(event) => onGripPointerDown(event, param.id)}
                  style={{ ...iconBtn, cursor: 'grab' }}
                >
                  <GripVertical size={14} />
                </button>
                <input
                  aria-label={`Name of ${param.name}`}
                  value={name}
                  onFocus={() => setNameDraft({ id: param.id, text: param.name })}
                  onChange={(event) => setNameDraft({ id: param.id, text: event.target.value })}
                  onBlur={() => commitName(param)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      (event.target as HTMLInputElement).blur();
                    }
                  }}
                  style={fieldStyle}
                />
                <VariableOfferInput
                  aria-label={`Value of ${param.name}`}
                  title={value.error ?? value.label}
                  value={expr}
                  onFocus={() => setExprDraft({ id: param.id, text: asExprString(param.expr) })}
                  onChange={(event) => setExprDraft({ id: param.id, text: event.target.value })}
                  onBlur={() => commitExpr(param)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitExpr(param);
                    }
                  }}
                  style={value.error ? { ...fieldStyle, border: `1px solid ${cssVar('danger')}` } : fieldStyle}
                />
                <button
                  type="button"
                  aria-label={`Delete ${param.name}`}
                  title="Delete"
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
                  <Trash2 size={14} />
                </button>
              </div>
            );
          })
        )}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          addVariable();
        }}
        style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr 88px 28px', gap: 6, padding: 8, borderTop: `1px solid ${cssVar('border')}` }}
      >
        <input
          ref={addNameRef}
          aria-label="New variable name"
          placeholder="name"
          value={addName}
          onChange={(event) => setAddName(event.target.value)}
          style={fieldStyle}
        />
        <VariableOfferInput
          aria-label="New variable expression"
          placeholder="10 mm"
          value={addExpr}
          onChange={(event) => setAddExpr(event.target.value)}
          style={fieldStyle}
        />
        <select aria-label="New variable unit" value={addUnit} onChange={(event) => setAddUnit(event.target.value as UnitKind)} style={selectStyle}>
          {UNITS.map((unit) => (
            <option key={unit} value={unit}>
              {unit}
            </option>
          ))}
        </select>
        <button type="submit" aria-label="Add variable" title="Add variable" style={iconBtn}>
          <Plus size={14} />
        </button>
      </form>
      <div
        role="separator"
        aria-label="Resize variables window"
        onPointerDown={onResizePointerDown}
        style={{
          position: 'absolute',
          right: 0,
          bottom: 0,
          width: 16,
          height: 16,
          cursor: 'nwse-resize',
        }}
      />
    </section>
  );
}

const iconBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 26,
  height: 26,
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
  height: 26,
  padding: '0 6px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 12,
};

const selectStyle: CSSProperties = {
  height: 24,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
  color: cssVar('text'),
  font: 'inherit',
  fontSize: 11,
};
