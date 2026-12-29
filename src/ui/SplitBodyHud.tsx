import React from 'react';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import { browserBodyRows } from './browserBodies';
import { planeForDatumId, type SplitBodyToolRef } from '../solid/splitBody';
import { useSplitBodyStore } from '../solid/splitBodySession';
import {
  HudActions,
  HudCheckbox,
  HudPair,
  HudStepBadge,
  HudSteps,
  ToolHudShell,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { hudCommitBtnStyle } from './hudStyles';
import { QuickPlaneButton, launchQuickPlane } from './QuickPlaneButton';
import { t as translate, useT } from '../i18n';

function toolLabel(tool: SplitBodyToolRef | null): string {
  if (!tool) return translate('hud.common.pickPlane');
  if (tool.kind === 'datum') {
    const plane = planeForDatumId(tool.id);
    if (plane === 'xy') return translate('hud.splitBody.xyPlane');
    if (plane === 'xz') return translate('hud.splitBody.xzPlane');
    if (plane === 'yz') return translate('hud.splitBody.yzPlane');
    const datum = useDocumentStore.getState().document.datums[tool.id];
    return datum?.name ?? tool.id;
  }
  if (tool.kind === 'constructionPlane') {
    const datum = useDocumentStore.getState().document.datums[tool.id];
    return datum?.name ?? translate('hud.splitBody.constructionPlane');
  }
  if (tool.kind === 'face') {
    const doc = useDocumentStore.getState().document;
    const kernel = useKernelStore.getState();
    const row = browserBodyRows(doc.bodies, kernel.solids, kernel.generation, doc.bodyOrder).find(
      (b) => b.id === tool.body,
    );
    const rawName = row?.name ?? doc.bodies[tool.body]?.name;
    const bodyName = rawName && rawName !== tool.body && !rawName.startsWith('body_') ? rawName : translate('hud.common.body');
    return translate('hud.splitBody.faceOnBody', { name: bodyName });
  }
  const sketch = useDocumentStore
    .getState()
    .document.features.find((f) => f.id === tool.sketchId);
  const skName = sketch?.name ?? translate('hud.splitBody.sketchFallback');
  return tool.lineIds.length > 1
    ? translate('hud.splitBody.sketchCurves', { name: skName, count: tool.lineIds.length })
    : translate('hud.splitBody.sketchCurve', { name: skName });
}

export function SplitBodyHud() {
  const t = useT();
  const active = useSplitBodyStore((s) => s.active);
  const editingId = useSplitBodyStore((s) => s.editingId);
  const pick = useSplitBodyStore((s) => s.pick);
  const targetBodies = useSplitBodyStore((s) => s.targetBodies);
  const tool = useSplitBodyStore((s) => s.tool);
  const extendTool = useSplitBodyStore((s) => s.extendTool);
  const error = useSplitBodyStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);

  const setPick = useSplitBodyStore((s) => s.setPick);
  const setExtendTool = useSplitBodyStore((s) => s.setExtendTool);
  const clearTargets = useSplitBodyStore((s) => s.clearTargets);
  const clearTool = useSplitBodyStore((s) => s.clearTool);
  const commit = useSplitBodyStore((s) => s.commit);
  const close = useSplitBodyStore((s) => s.close);

  if (!active) return null;

  const displayError = error ?? previewError;
  const canCommit = targetBodies.length > 0 && tool !== null && !previewError;

  const canQuickPlane = !editingId;
  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const cur = useSplitBodyStore.getState();
    const snapshot = {
      targetBodies: [...cur.targetBodies],
      tool: cur.tool,
      extendTool: cur.extendTool,
      pick: cur.pick,
    };
    launchQuickPlane(kind, t('hud.splitBody.title'), (planeId) => {
      const store = useSplitBodyStore.getState();
      store.open();
      const nextTool: SplitBodyToolRef | null = planeId
        ? { kind: 'constructionPlane', id: planeId }
        : snapshot.tool;
      useSplitBodyStore.setState({
        active: true,
        targetBodies: snapshot.targetBodies,
        tool: nextTool,
        extendTool: snapshot.extendTool,
        pick: planeId ? 'tool' : snapshot.pick,
        error: null,
      });
      useSplitBodyStore.getState().syncPreview();
    });
  };

  return (
    <ToolHudShell
      category="solid"
      toolId="splitBody"
      title={t('hud.splitBody.title')}
      hideNumpad
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.splitBody.cancel')}
      error={displayError}
    >
      <SplitBodyHudBody
        pick={pick}
        targetBodiesCount={targetBodies.length}
        tool={tool}
        extendTool={extendTool}
        canCommit={canCommit}
        hasPreviewError={!!previewError}
        canQuickPlane={canQuickPlane}
        onQuickPlane={handleQuickPlane}
        setPick={setPick}
        setExtendTool={setExtendTool}
        clearTargets={clearTargets}
        clearTool={clearTool}
      />
    </ToolHudShell>
  );
}

function SplitBodyHudBody({
  pick,
  targetBodiesCount,
  tool,
  extendTool,
  canCommit,
  hasPreviewError,
  canQuickPlane,
  onQuickPlane,
  setPick,
  setExtendTool,
  clearTargets,
  clearTool,
}: {
  pick: 'bodies' | 'tool';
  targetBodiesCount: number;
  tool: SplitBodyToolRef | null;
  extendTool: boolean;
  canCommit: boolean;
  hasPreviewError: boolean;
  canQuickPlane: boolean;
  onQuickPlane: (kind: Parameters<typeof launchQuickPlane>[0]) => void;
  setPick: (pick: 'bodies' | 'tool') => void;
  setExtendTool: (extend: boolean) => void;
  clearTargets: () => void;
  clearTool: () => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();

  const stepsRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel={t('hud.splitBody.selectionStepAria')}>
          <span
            data-step-state={targetBodiesCount > 0 ? 'done' : pick === 'bodies' ? 'active' : 'missing'}
            style={hudStepSegmentStateStyle('solid', pick === 'bodies', targetBodiesCount > 0, false, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPick('bodies')}
              aria-pressed={pick === 'bodies'}
              aria-required={targetBodiesCount === 0 ? true : undefined}
              style={hudStepHitStateBtnStyle('solid', pick === 'bodies', targetBodiesCount > 0)}
              title={
                targetBodiesCount > 0
                  ? t('hud.splitBody.step1Done', { count: targetBodiesCount })
                  : t('hud.splitBody.step1Req')
              }
            >
              <HudStepBadge step={1} active={pick === 'bodies'} done={targetBodiesCount > 0} />
              <span style={hudStepTextStyle}>
                {targetBodiesCount > 0
                  ? t('hud.common.bodiesCount', { count: targetBodiesCount })
                  : t('hud.common.selectBodies')}
              </span>
            </button>
            {targetBodiesCount > 0 && (
              <button
                type="button"
                aria-label={t('hud.splitBody.clearBodies')}
                title={t('hud.splitBody.clearBodies')}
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
            data-step-state={tool !== null ? 'done' : pick === 'tool' ? 'active' : 'missing'}
            style={hudStepSegmentStateStyle('solid', pick === 'tool', tool !== null, true, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPick('tool')}
              aria-pressed={pick === 'tool'}
              aria-required={tool === null ? true : undefined}
              style={hudStepHitStateBtnStyle('solid', pick === 'tool', tool !== null)}
              title={
                tool !== null
                  ? t('hud.splitBody.step2Done')
                  : t('hud.splitBody.step2Req')
              }
            >
              <HudStepBadge step={2} active={pick === 'tool'} done={tool !== null} />
              <span style={hudStepTextStyle}>{toolLabel(tool)}</span>
            </button>
            {tool && (
              <button
                type="button"
                aria-label={t('hud.splitBody.clearPlane')}
                title={t('hud.splitBody.clearPlane')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  clearTool();
                }}
                style={clearBtnStyle}
              >
                ×
              </button>
            )}
          </span>
        </HudSteps>
      </div>

      {canQuickPlane && (
        <QuickPlaneButton toolLabel={t('hud.splitBody.title')} onLaunch={onQuickPlane} />
      )}
    </HudPair>
  );

  const commitTitle = canCommit
    ? t('hud.splitBody.applyEnter')
    : targetBodiesCount === 0 && tool === null
      ? t('hud.splitBody.selectBothFirst')
      : targetBodiesCount === 0
        ? t('hud.splitBody.selectBodiesFirst')
        : tool === null
          ? t('hud.splitBody.pickPlaneFirst')
          : hasPreviewError
            ? t('hud.splitBody.fixErrorFirst')
            : t('hud.splitBody.applyEnter');

  return (
    <>
      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsRow}
        </div>
      ) : (
        stepsRow
      )}

      <HudCheckbox
        checked={extendTool}
        onChange={setExtendTool}
        label={t('hud.splitBody.extendTool')}
        title={t('hud.splitBody.extendToolTitle')}
      />

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={commitBtnStyle(!canCommit)}
          title={commitTitle}
        >
          {t('hud.splitBody.splitBtn')}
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
