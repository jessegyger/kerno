import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import { useMoveStore, type MoveActiveEdit } from '../solid/moveSession';
import { autoFocusSelect, bindDraggedInput, type MoveDragInputId } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudSteps,
  ToolHudShell,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudAccent, hudCommitBtnStyle, hudStepHitBtnStyle, hudStepSegmentStyle } from './hudStyles';
import { cssVar } from './theme';
import { useDisplayLengthUnit } from './UnitLabel';

const ALL_INPUT_IDS: readonly MoveDragInputId[] = [
  'move-active',
  'move-tx',
  'move-ty',
  'move-tz',
  'move-rx',
  'move-ry',
  'move-rz',
];

export function MoveHud() {
  const active = useMoveStore((s) => s.active);
  const target = useMoveStore((s) => s.target);
  const bodyIds = useMoveStore((s) => s.bodyIds);
  const faces = useMoveStore((s) => s.faces);
  const copy = useMoveStore((s) => s.copy);
  const activeEdit = useMoveStore((s) => s.activeEdit);
  const editText = useMoveStore((s) => s.editText);
  const dragSeq = useMoveStore((s) => s.dragSeq);
  const error = useMoveStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);

  const setTarget = useMoveStore((s) => s.setTarget);
  const clearPicks = useMoveStore((s) => s.clearPicks);
  const setCopy = useMoveStore((s) => s.setCopy);
  const setEditText = useMoveStore((s) => s.setEditText);
  const commit = useMoveStore((s) => s.commit);
  const close = useMoveStore((s) => s.close);

  const inputRef = useRef<HTMLInputElement>(null);
  const [fieldHot, setFieldHot] = useState(false);

  const hasEditInput = !!activeEdit;

  useEffect(() => {
    if (!active || !hasEditInput) return;
    const unsubs = ALL_INPUT_IDS.map((id) => bindDraggedInput(id, () => inputRef.current));
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [active, hasEditInput]);

  useLayoutEffect(() => {
    if (!active || !activeEdit) return;
    autoFocusSelect(inputRef.current);
  }, [active, activeEdit?.kind, activeEdit?.axis, activeEdit?.dragging, dragSeq]);

  if (!active) return null;

  const hasPick = target === 'faces' ? faces.length > 0 : bodyIds.length > 0;
  const displayError = error ?? (target === 'faces' ? previewError : null);

  return (
    <ToolHudShell
      category="solid"
      toolId="move"
      title="Move"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel move"
      error={displayError}
    >
      <MoveHudBody
        target={target}
        bodyCount={bodyIds.length}
        faceCount={faces.length}
        copy={copy}
        activeEdit={activeEdit}
        editText={editText}
        hasPick={hasPick}
        fieldHot={fieldHot}
        inputRef={inputRef}
        setFieldHot={setFieldHot}
        setTarget={setTarget}
        clearPicks={clearPicks}
        setCopy={setCopy}
        setEditText={setEditText}
      />
    </ToolHudShell>
  );
}

function MoveHudBody({
  target,
  bodyCount,
  faceCount,
  copy,
  activeEdit,
  editText,
  hasPick,
  fieldHot,
  inputRef,
  setFieldHot,
  setTarget,
  clearPicks,
  setCopy,
  setEditText,
}: {
  target: ReturnType<typeof useMoveStore.getState>['target'];
  bodyCount: number;
  faceCount: number;
  copy: boolean;
  activeEdit: MoveActiveEdit | null;
  editText: string;
  hasPick: boolean;
  fieldHot: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  setFieldHot: (hot: boolean) => void;
  setTarget: (target: ReturnType<typeof useMoveStore.getState>['target']) => void;
  clearPicks: () => void;
  setCopy: (copy: boolean) => void;
  setEditText: (text: string) => void;
}) {
  const layout = useHudLayout();
  const displayUnit = useDisplayLengthUnit();
  const isVertical = layout === 'vertical';

  return (
    <>
      <HudSteps ariaLabel="Move target">
        <span style={modeSegmentStyle(target === 'body', false, isVertical)}>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setTarget('body')}
            aria-pressed={target === 'body'}
            style={modeHitBtnStyle(target === 'body')}
          >
            {bodyCount > 0 ? `Bodies (${bodyCount})` : 'Bodies'}
          </button>
          {bodyCount > 0 && (
            <button
              type="button"
              aria-label="Clear bodies"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearPicks();
              }}
              style={clearBtnStyle}
              title="Clear selected bodies"
            >
              ×
            </button>
          )}
        </span>

        <span style={modeSegmentStyle(target === 'faces', true, isVertical)}>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setTarget('faces')}
            aria-pressed={target === 'faces'}
            style={modeHitBtnStyle(target === 'faces')}
          >
            {faceCount > 0 ? `Faces (${faceCount})` : 'Faces'}
          </button>
          {faceCount > 0 && (
            <button
              type="button"
              aria-label="Clear faces"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearPicks();
              }}
              style={clearBtnStyle}
              title="Clear selected faces"
            >
              ×
            </button>
          )}
        </span>
      </HudSteps>

      {isVertical ? (
        activeEdit ? (
          <HudField label={activeEdit.kind === 'translate' ? 'Distance' : 'Angle'}>
            <HudPair>
              <VariableOfferInput
                ref={inputRef}
                value={editText}
                readOnly={activeEdit.dragging}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                aria-label={activeEdit.kind === 'translate' ? 'Move distance' : 'Move rotation degrees'}
                onFocus={() => setFieldHot(true)}
                onBlur={() => setFieldHot(false)}
                onChange={(event) => setEditText(event.target.value)}
                style={{
                  ...inputStyle(fieldHot),
                  width: Math.min(132, Math.max(72, editText.length > 10 ? 72 + (editText.length - 10) * 7 : 72)),
                }}
              />
              <em style={unitStyle}>{activeEdit.kind === 'translate' ? displayUnit : '°'}</em>
            </HudPair>
          </HudField>
        ) : (
          <div style={{ fontSize: 11, color: cssVar('text-muted') }}>
            {hasPick ? 'Drag triad arrow or ring' : 'Select bodies or faces'}
          </div>
        )
      ) : (
        <div style={fieldClusterSlotStyle}>
          {activeEdit && (
            <div style={fieldClusterStyle}>
              <VariableOfferInput
                ref={inputRef}
                value={editText}
                readOnly={activeEdit.dragging}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                aria-label={activeEdit.kind === 'translate' ? 'Move distance' : 'Move rotation degrees'}
                onFocus={() => setFieldHot(true)}
                onBlur={() => setFieldHot(false)}
                onChange={(event) => setEditText(event.target.value)}
                style={inputStyle(fieldHot)}
              />
              <em style={unitStyle}>{activeEdit.kind === 'translate' ? displayUnit : '°'}</em>
            </div>
          )}
        </div>
      )}

      {target === 'body' && (
        <HudCheckbox
          checked={copy}
          onChange={setCopy}
          label="Copy body"
          title="Keep original body and create a moved copy on Enter/OK"
        />
      )}

      <HudActions>
        <button
          type="submit"
          disabled={!hasPick}
          style={commitBtnStyle(!hasPick)}
          title="Apply move (Enter)"
        >
          OK
        </button>
      </HudActions>
    </>
  );
}

function modeSegmentStyle(on: boolean, borderLeft: boolean, isVertical: boolean): React.CSSProperties {
  const base = hudStepSegmentStyle('solid', on, borderLeft);
  return isVertical ? { ...base, flex: '1 0 auto', justifyContent: 'space-between' } : base;
}

function modeHitBtnStyle(on: boolean): React.CSSProperties {
  return { ...hudStepHitBtnStyle('solid', on), whiteSpace: 'nowrap' };
}

const clearBtnStyle: React.CSSProperties = {
  marginLeft: 6,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
  cursor: 'pointer',
  flexShrink: 0,
};

const fieldClusterSlotStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  width: 99,
  minWidth: 99,
  flexShrink: 0,
};

const fieldClusterStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  flexShrink: 0,
};

function inputStyle(hot: boolean): React.CSSProperties {
  return {
    width: 76,
    height: 26,
    padding: '0 8px',
    background: cssVar('input-bg'),
    color: cssVar('text'),
    border: `1px solid ${hot ? hudAccent('solid') : cssVar('border')}`,
    borderRadius: 6,
    outline: 'none',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontVariantNumeric: 'tabular-nums',
    fontSize: 13,
    textAlign: 'right',
    flexShrink: 0,
  };
}

const unitStyle: React.CSSProperties = {
  fontStyle: 'normal',
  fontSize: 11,
  color: cssVar('text-muted'),
  minWidth: 18,
  whiteSpace: 'nowrap',
};

function commitBtnStyle(disabled: boolean): React.CSSProperties {
  return { ...hudCommitBtnStyle('solid', disabled), height: 26, padding: '0 11px' };
}
