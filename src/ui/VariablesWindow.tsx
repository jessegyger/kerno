/**
 * Variables window. Add, rename, edit expressions/units/comments, delete, and drag to reorder.
 * Uses the shared ToolHudShell floating/dockable window engine (8-way resize, theme chrome).
 */
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { GripVertical, Plus, Trash2 } from 'lucide-react';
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
import { FxMark } from './marks';
import { ToolHudShell } from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { retargetOpenInputs } from './variableRename';
import { useVariablesWindow } from './variablesStore';
import { useDisplayLengthUnit } from './UnitLabel';

const UNITS: UnitKind[] = ['length', 'angle', 'count', 'scalar', 'boolean'];

function unitShortLabel(unit: UnitKind, displayLengthUnit: string): string {
  if (unit === 'length') return displayLengthUnit;
  if (unit === 'angle') return 'deg';
  if (unit === 'count') return 'count';
  if (unit === 'boolean') return 'bool';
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

const ROW_GRID = '22px minmax(110px, 1.05fr) 64px minmax(150px, 1.8fr) minmax(76px, 0.75fr) minmax(90px, 1fr) 26px';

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
  const [error, setError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<{ id: string; text: string } | null>(null);
  const [exprDraft, setExprDraft] = useState<{ id: string; text: string } | null>(null);
  const [commentDraft, setCommentDraft] = useState<{ id: string; text: string } | null>(null);
  const [addName, setAddName] = useState('');
  const [addExpr, setAddExpr] = useState('');
  const [addUnit, setAddUnit] = useState<UnitKind>('length');
  const [addComment, setAddComment] = useState('');
  const [dragIds, setDragIds] = useState<string[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const addNameRef = useRef<HTMLInputElement>(null);
  const dragIdsRef = useRef<string[] | null>(null);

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

  const commitComment = (param: Parameter) => {
    const text = (commentDraft?.id === param.id ? commentDraft.text : (param.comment ?? '')).trim();
    setCommentDraft(null);
    if (text === (param.comment ?? '').trim()) return;
    dispatch({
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
  };

  const addVariable = (): boolean => {
    const expr = addExpr.trim();
    const chosen = freeVariableName(addName, parameters);
    if ('error' in chosen) {
      setError(chosen.error);
      return false;
    }
    const name = chosen.name;
    const issue = expressionIssue(expr, ctx, addUnit);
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

  const confirmAndClose = () => {
    setError(null);
    if (nameDraft) {
      const target = useDocumentStore.getState().document.parameters[nameDraft.id];
      if (target) commitName(target);
    }
    if (exprDraft) {
      const target = useDocumentStore.getState().document.parameters[exprDraft.id];
      if (target) commitExpr(target);
    }
    if (commentDraft) {
      const target = useDocumentStore.getState().document.parameters[commentDraft.id];
      if (target) commitComment(target);
    }
    if (addName.trim() || addExpr.trim()) {
      if (!addVariable()) return;
    }
    useKernelStore.getState().regenerate(useDocumentStore.getState().document);
    close();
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
      title={`Variables (${shown.length})`}
      toolId="variables"
      icon={<VariablesFxIcon />}
      as="div"
      verticalWidth={760}
      defaultHeight={440}
      minWidth={520}
      minHeight={220}
      variant="panel"
      onClose={close}
      closeLabel="Close variables"
      closeTitle="Close"
      error={error}
      dataTestId="variables-window"
    >
      <div
        role="dialog"
        aria-label="Variables"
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
        {/* Hint row */}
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
            Supports math: <code style={{ fontSize: 10.5 }}>if(cond; a; b)</code>, <code style={{ fontSize: 10.5 }}>min/max</code>, <code style={{ fontSize: 10.5 }}>and/or</code>, units
          </span>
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
          <span>Name</span>
          <span>Unit</span>
          <span>Expression</span>
          <span style={{ textAlign: 'right' }}>Value</span>
          <span>Comments</span>
          <span />
        </div>

        <div ref={listRef} className="gcad-chrome-scroll" style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '4px 8px' }}>
          {shown.length === 0 ? (
            <p style={{ margin: '10px 4px', fontSize: 12, color: cssVar('text-muted') }}>No variables yet.</p>
          ) : (
            shown.map((param) => {
              const value = variableValueLabel(param, ctx, units);
              const name = nameDraft?.id === param.id ? nameDraft.text : param.name;
              const expr = exprDraft?.id === param.id ? exprDraft.text : asExprString(param.expr);
              const comment = commentDraft?.id === param.id ? commentDraft.text : (param.comment ?? '');
              const unitOptions = UNITS.includes(param.unitKind) ? UNITS : [...UNITS, param.unitKind];
              return (
                <div
                  key={param.id}
                  data-var-id={param.id}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: ROW_GRID,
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
                    <GripVertical size={13} />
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
                  <select
                    aria-label={`Unit of ${param.name}`}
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
                  <VariableOfferInput
                    aria-label={`Expression of ${param.name}`}
                    title={expr}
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
                  <span
                    aria-label={`Value of ${param.name}`}
                    title={value.error ?? value.label}
                    style={{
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
                    {value.error ? 'Error' : value.label}
                  </span>
                  <input
                    aria-label={`Comment for ${param.name}`}
                    placeholder="—"
                    value={comment}
                    onFocus={() => setCommentDraft({ id: param.id, text: param.comment ?? '' })}
                    onChange={(event) => setCommentDraft({ id: param.id, text: event.target.value })}
                    onBlur={() => commitComment(param)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        (event.target as HTMLInputElement).blur();
                      }
                    }}
                    style={{ ...fieldStyle, color: cssVar('text-muted') }}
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
            aria-label="New variable name"
            placeholder="name"
            value={addName}
            onChange={(event) => setAddName(event.target.value)}
            style={fieldStyle}
          />
          <select aria-label="New variable unit" value={addUnit} onChange={(event) => setAddUnit(event.target.value as UnitKind)} style={selectStyle}>
            {UNITS.map((unit) => (
              <option key={unit} value={unit}>
                {unitShortLabel(unit, displayUnit)}
              </option>
            ))}
          </select>
          <VariableOfferInput
            aria-label="New variable expression"
            placeholder="10 mm"
            value={addExpr}
            onChange={(event) => setAddExpr(event.target.value)}
            style={fieldStyle}
          />
          <span style={{ fontSize: 11, color: cssVar('text-disabled'), textAlign: 'right', padding: '0 4px' }}>auto</span>
          <input
            aria-label="New variable comment"
            placeholder="comment"
            value={addComment}
            onChange={(event) => setAddComment(event.target.value)}
            style={fieldStyle}
          />
          <button type="submit" aria-label="Add variable" title="Add variable" style={iconBtn}>
            <Plus size={14} />
          </button>
        </form>

        {/* Footer with OK button */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            padding: '6px 8px',
            borderTop: `1px solid ${cssVar('border')}`,
          }}
        >
          <button
            type="button"
            aria-label="OK"
            title="Apply changes and close"
            onMouseDown={(event) => event.preventDefault()}
            onClick={confirmAndClose}
            style={{
              height: 26,
              padding: '0 14px',
              borderRadius: 6,
              border: `1px solid ${cssVar('accent-border-strong')}`,
              background: cssVar('accent-soft'),
              color: cssVar('accent'),
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            OK
          </button>
        </div>
      </div>
    </ToolHudShell>
  );
}

const iconBtn: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 24,
  height: 24,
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
