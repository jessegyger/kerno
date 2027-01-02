import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import { useMoveStore, type MoveActiveEdit } from '../solid/moveSession';
import { autoFocusSelect, bindDraggedInput, type MoveDragInputId } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudField,
  HudPair,
  HudSection,
  HudSegmented,
  HudStatusPill,
  HudStepBadge,
  HudStepLabelValue,
  HudSteps,
  HudTabs,
  ToolHudShell,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudAccent, hudCommitBtnStyle } from './hudStyles';
import { cssVar } from './theme';
import { useDisplayLengthUnit } from './UnitLabel';
import { useT } from '../i18n';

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
  const t = useT();
  const active = useMoveStore((s) => s.active);
  const target = useMoveStore((s) => s.target);
  const moveType = useMoveStore((s) => s.moveType);
  const p2pOrigin = useMoveStore((s) => s.p2pOrigin);
  const p2pTargetLocked = useMoveStore((s) => s.p2pTargetLocked);
  const bodyIds = useMoveStore((s) => s.bodyIds);
  const faces = useMoveStore((s) => s.faces);
  const copy = useMoveStore((s) => s.copy);
  const activeEdit = useMoveStore((s) => s.activeEdit);
  const editText = useMoveStore((s) => s.editText);
  const dragSeq = useMoveStore((s) => s.dragSeq);
  const error = useMoveStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);

  const setTarget = useMoveStore((s) => s.setTarget);
  const setMoveType = useMoveStore((s) => s.setMoveType);
  const clearP2pOrigin = useMoveStore((s) => s.clearP2pOrigin);
  const clearP2pTarget = useMoveStore((s) => s.clearP2pTarget);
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
  const modeTabs = [
    { id: 'body', label: t('hud.common.bodies'), title: t('hud.move.tabBodiesTitle') },
    { id: 'faces', label: t('hud.common.faces'), title: t('hud.move.tabFacesTitle') },
  ] as const;

  return (
    <ToolHudShell
      category="solid"
      toolId="move"
      title={t('hud.move.title')}
      autoHeight
      phoneHeaderSlot={
        <HudTabs
          ariaLabel={t('hud.move.targetAria')}
          activeId={target}
          onChange={(id) => setTarget(id as typeof target)}
          tabs={modeTabs}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.move.cancel')}
      error={displayError}
    >
      <MoveHudBody
        target={target}
        moveType={moveType}
        p2pOrigin={p2pOrigin}
        p2pTargetLocked={p2pTargetLocked}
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
        setMoveType={setMoveType}
        clearP2pOrigin={clearP2pOrigin}
        clearP2pTarget={clearP2pTarget}
        clearPicks={clearPicks}
        setCopy={setCopy}
        setEditText={setEditText}
      />
    </ToolHudShell>
  );
}

function MoveHudBody({
  target,
  moveType,
  p2pOrigin,
  p2pTargetLocked,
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
  setMoveType,
  clearP2pOrigin,
  clearP2pTarget,
  clearPicks,
  setCopy,
  setEditText,
}: {
  target: ReturnType<typeof useMoveStore.getState>['target'];
  moveType: ReturnType<typeof useMoveStore.getState>['moveType'];
  p2pOrigin: [number, number, number] | null;
  p2pTargetLocked: boolean;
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
  setMoveType: (moveType: ReturnType<typeof useMoveStore.getState>['moveType']) => void;
  clearP2pOrigin: () => void;
  clearP2pTarget: () => void;
  clearPicks: () => void;
  setCopy: (copy: boolean) => void;
  setEditText: (text: string) => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const displayUnit = useDisplayLengthUnit();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();

  const pickLabel =
    target === 'faces'
      ? faceCount > 0
        ? t('hud.common.facesCount', { count: faceCount })
        : t('hud.common.selectFaces')
      : bodyCount > 0
        ? t('hud.common.bodiesCount', { count: bodyCount })
        : t('hud.common.selectBodies');

  const selectionRow = (
    <div style={isVertical ? { width: '100%', minWidth: 0 } : { display: 'contents' }}>
      <HudSteps ariaLabel={t('hud.move.selectionStepAria')}>
        <span
          data-step-state={hasPick ? 'done' : 'active'}
          style={hudStepSegmentStateStyle('solid', !hasPick, hasPick, false, isVertical)}
        >
          <span
            aria-required={!hasPick ? true : undefined}
            style={{
              ...hudStepHitStateBtnStyle('solid', !hasPick, hasPick),
              cursor: 'default',
            }}
            title={
              hasPick
                ? t('hud.move.selectionComplete', { count: target === 'faces' ? faceCount : bodyCount })
                : target === 'faces'
                  ? t('hud.move.reqFaces')
                  : t('hud.move.reqBodies')
            }
          >
            <HudStepBadge step={1} active={!hasPick} done={hasPick} />
            <HudStepLabelValue
              label="Objects"
              value={hasPick ? pickLabel : null}
              emptyText={pickLabel}
              isVertical={isVertical}
            />
          </span>
          {hasPick && (
            <button
              type="button"
              aria-label={target === 'faces' ? t('hud.move.clearFaces') : t('hud.move.clearBodies')}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                clearPicks();
              }}
              style={clearBtnStyle}
              title={target === 'faces' ? t('hud.common.clearSelectedFaces') : t('hud.common.clearSelectedBodies')}
            >
              ×
            </button>
          )}
        </span>
      </HudSteps>
    </div>
  );

  const modeTabs = [
    { id: 'body', label: t('hud.common.bodies'), title: t('hud.move.tabBodiesTitle') },
    { id: 'faces', label: t('hud.common.faces'), title: t('hud.move.tabFacesTitle') },
  ] as const;

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel={t('hud.move.targetAria')}
          activeId={target}
          onChange={(id) => setTarget(id as typeof target)}
          tabs={modeTabs}
        />
      )}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {selectionRow}
        </div>
      ) : (
        selectionRow
      )}

      {target === 'body' && (
        <HudSection title={t('hud.common.mode')} divided={isVertical}>
          <HudSegmented connected ariaLabel={t('hud.move.typeAria')}>
            <button
              type="button"
              aria-pressed={moveType === 'free'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setMoveType('free')}
              style={adaptiveModeBtnStyle('solid', moveType === 'free', layout, { height: 26 })}
            >
              {t('hud.move.freeMove')}
            </button>
            <button
              type="button"
              aria-pressed={moveType === 'pointToPoint'}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setMoveType('pointToPoint')}
              style={adaptiveModeBtnStyle('solid', moveType === 'pointToPoint', layout, { height: 26 })}
            >
              {t('hud.move.pointToPoint')}
            </button>
          </HudSegmented>
        </HudSection>
      )}

      {target === 'body' && moveType === 'pointToPoint' ? (
        <div
          style={
            isVertical
              ? { display: 'flex', flexDirection: 'column', gap: 4, width: '100%', minWidth: 0 }
              : { display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0 }
          }
        >
          <HudStatusPill filled={!!p2pOrigin} active={hasPick && !p2pOrigin}>
            <span style={p2pPillLabelStyle}>
              <HudStepBadge step={2} active={hasPick && !p2pOrigin} done={!!p2pOrigin} />
              <span
                style={{
                  ...hudStepTextStyle,
                  fontSize: 11.5,
                  color: p2pOrigin ? cssVar('text') : hasPick ? hudAccent('solid') : cssVar('text-muted'),
                }}
              >
                {p2pOrigin ? t('hud.move.startPointSet') : t('hud.move.clickStartPoint')}
              </span>
            </span>
            {p2pOrigin && (
              <button
                type="button"
                aria-label={t('hud.move.clearOriginPoint')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={clearP2pOrigin}
                style={clearBtnStyle}
              >
                ×
              </button>
            )}
          </HudStatusPill>
          {p2pOrigin && (
            <HudStatusPill filled={p2pTargetLocked} active={!p2pTargetLocked}>
              <span style={p2pPillLabelStyle}>
                <HudStepBadge step={3} active={!p2pTargetLocked} done={p2pTargetLocked} />
                <span
                  style={{
                    ...hudStepTextStyle,
                    fontSize: 11.5,
                    color: p2pTargetLocked ? cssVar('text') : hudAccent('solid'),
                  }}
                >
                  {p2pTargetLocked ? t('hud.move.movedEnter') : t('hud.move.clickTargetPoint')}
                </span>
              </span>
              {p2pTargetLocked && (
                <button
                  type="button"
                  aria-label={t('hud.move.repickTargetPoint')}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={clearP2pTarget}
                  style={clearBtnStyle}
                >
                  ×
                </button>
              )}
            </HudStatusPill>
          )}
        </div>
      ) : isVertical ? (
        activeEdit ? (
          <HudField label={activeEdit.kind === 'translate' ? t('hud.common.distance') : t('hud.common.angle')}>
            <HudPair>
              <VariableOfferInput
                ref={inputRef}
                value={editText}
                readOnly={activeEdit.dragging}
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                aria-label={activeEdit.kind === 'translate' ? t('hud.move.distanceAria') : t('hud.move.rotationAria')}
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
            {hasPick
              ? t('hud.move.dragTriad')
              : target === 'faces'
                ? t('hud.move.selectFacesToMove')
                : t('hud.move.selectBodiesToMove')}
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
                aria-label={activeEdit.kind === 'translate' ? t('hud.move.distanceAria') : t('hud.move.rotationAria')}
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
          label={t('hud.move.copyBody')}
          title={t('hud.move.copyBodyTitle')}
        />
      )}

      <HudActions>
        <button
          type="submit"
          disabled={!hasPick}
          style={commitBtnStyle(!hasPick)}
          title={
            hasPick
              ? t('hud.move.applyEnter')
              : target === 'faces'
                ? t('hud.move.selectFacesFirst')
                : t('hud.move.selectBodiesFirst')
          }
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

const p2pPillLabelStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  flex: 1,
  minWidth: 0,
  padding: '0 4px',
  overflow: 'hidden',
};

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
