import React from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import type { MirrorOperation, MirrorType } from '../solid/mirror';
import { useMirrorStore, type MirrorPlaneSelection } from '../solid/mirrorSession';
import {
  HudActions,
  HudPair,
  HudSection,
  HudSegmented,
  HudStepBadge,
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
import { cssVar } from './theme';
import { hudCommitBtnStyle } from './hudStyles';
import { QuickPlaneButton, launchQuickPlane } from './QuickPlaneButton';
import { t as translate, useT } from '../i18n';

function planeLabel(plane: MirrorPlaneSelection | null): string {
  if (!plane) return translate('hud.common.pickPlane');
  if (plane.kind === 'datum') return translate('hud.mirror.planeDatum', { name: plane.datum.toUpperCase() });
  if (plane.kind === 'construction') {
    const datum = useDocumentStore.getState().document.datums[plane.planeId];
    return translate('hud.mirror.planeDatum', { name: datum?.name ?? translate('hud.mirror.planeConstructionFallback') });
  }
  return translate('hud.mirror.planeFace');
}

export function MirrorHud() {
  const t = useT();
  const active = useMirrorStore((s) => s.active);
  const editingId = useMirrorStore((s) => s.editingId);
  const type = useMirrorStore((s) => s.type);
  const pick = useMirrorStore((s) => s.pick);
  const operation = useMirrorStore((s) => s.operation);
  const halfMode = useMirrorStore((s) => s.halfMode);
  const halfSide = useMirrorStore((s) => s.halfSide);
  const bodyIds = useMirrorStore((s) => s.bodyIds);
  const faces = useMirrorStore((s) => s.faces);
  const featureIds = useMirrorStore((s) => s.featureIds);
  const plane = useMirrorStore((s) => s.plane);
  const error = useMirrorStore((s) => s.error);
  const previewError = useKernelStore((s) => s.previewError);

  const setType = useMirrorStore((s) => s.setType);
  const setPick = useMirrorStore((s) => s.setPick);
  const setOperation = useMirrorStore((s) => s.setOperation);
  const setHalfMode = useMirrorStore((s) => s.setHalfMode);
  const flipHalfSide = useMirrorStore((s) => s.flipHalfSide);
  const clearObjects = useMirrorStore((s) => s.clearObjects);
  const clearPlane = useMirrorStore((s) => s.clearPlane);
  const commit = useMirrorStore((s) => s.commit);
  const close = useMirrorStore((s) => s.close);

  if (!active) return null;

  const objectCount =
    type === 'bodies' ? bodyIds.length : type === 'features' ? featureIds.length : faces.length;
  const objectLabel =
    type === 'bodies'
      ? objectCount > 0
        ? t('hud.common.bodiesCount', { count: objectCount })
        : t('hud.common.selectBodies')
      : type === 'features'
        ? objectCount > 0
          ? t('hud.common.featuresCount', { count: objectCount })
          : t('hud.mirror.selectFeatures')
        : objectCount > 0
          ? t('hud.common.facesCount', { count: objectCount })
          : t('hud.common.selectFaces');

  const canCommit = objectCount > 0 && plane !== null;
  const displayError = error ?? previewError;

  const canQuickPlane = !editingId;
  const handleQuickPlane = (kind: Parameters<typeof launchQuickPlane>[0]) => {
    const cur = useMirrorStore.getState();
    const snapshot = {
      type: cur.type,
      operation: cur.operation,
      halfMode: cur.halfMode,
      halfSide: cur.halfSide,
      bodyIds: [...cur.bodyIds],
      faces: [...cur.faces],
      featureIds: [...cur.featureIds],
      plane: cur.plane,
      pick: cur.pick,
    };
    launchQuickPlane(kind, t('hud.mirror.title'), (planeId) => {
      const store = useMirrorStore.getState();
      store.open();
      const nextPlane = planeId
        ? ({ kind: 'construction', planeId } as const)
        : snapshot.plane;
      useMirrorStore.setState({
        active: true,
        type: snapshot.type,
        operation: snapshot.operation,
        halfMode: snapshot.halfMode,
        halfSide: snapshot.halfSide,
        bodyIds: snapshot.bodyIds,
        faces: snapshot.faces,
        featureIds: snapshot.featureIds,
        plane: nextPlane,
        pick: planeId ? 'plane' : snapshot.pick,
        error: null,
      });
      useMirrorStore.getState().syncPreview();
    });
  };

  const modeTabs = [
    { id: 'bodies', label: t('hud.common.bodies'), title: t('hud.mirror.tabBodiesTitle') },
    { id: 'faces', label: t('hud.common.faces'), title: t('hud.mirror.tabFacesTitle') },
    { id: 'features', label: t('hud.common.features'), title: t('hud.mirror.tabFeaturesTitle') },
  ] as const;

  return (
    <ToolHudShell
      category="solid"
      toolId="mirror3d"
      title={t('hud.mirror.title')}
      hideNumpad
      phoneHeaderSlot={
        <HudTabs
          ariaLabel={t('hud.mirror.typeAria')}
          activeId={type}
          onChange={(id) => setType(id as MirrorType)}
          tabs={modeTabs}
        />
      }
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hud.mirror.cancel')}
      error={displayError}
    >
      <MirrorHudBody
        type={type}
        pick={pick}
        operation={operation}
        halfMode={halfMode}
        halfSide={halfSide}
        objectCount={objectCount}
        objectLabel={objectLabel}
        plane={plane}
        canCommit={canCommit}
        canQuickPlane={canQuickPlane}
        onQuickPlane={handleQuickPlane}
        setType={setType}
        setPick={setPick}
        setOperation={setOperation}
        setHalfMode={setHalfMode}
        flipHalfSide={flipHalfSide}
        clearObjects={clearObjects}
        clearPlane={clearPlane}
      />
    </ToolHudShell>
  );
}

function MirrorHudBody({
  type,
  pick,
  operation,
  halfMode,
  halfSide,
  objectCount,
  objectLabel,
  plane,
  canCommit,
  canQuickPlane,
  onQuickPlane,
  setType,
  setPick,
  setOperation,
  setHalfMode,
  flipHalfSide,
  clearObjects,
  clearPlane,
}: {
  type: MirrorType;
  pick: 'objects' | 'plane';
  operation: MirrorOperation;
  halfMode: boolean;
  halfSide: 1 | -1;
  objectCount: number;
  objectLabel: string;
  plane: MirrorPlaneSelection | null;
  canCommit: boolean;
  canQuickPlane: boolean;
  onQuickPlane: (kind: Parameters<typeof launchQuickPlane>[0]) => void;
  setType: (type: MirrorType) => void;
  setPick: (pick: 'objects' | 'plane') => void;
  setOperation: (op: MirrorOperation) => void;
  setHalfMode: (halfMode: boolean) => void;
  flipHalfSide: () => void;
  clearObjects: () => void;
  clearPlane: () => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();

  const modeTabs = [
    { id: 'bodies', label: t('hud.common.bodies'), title: t('hud.mirror.tabBodiesTitle') },
    { id: 'faces', label: t('hud.common.faces'), title: t('hud.mirror.tabFacesTitle') },
    { id: 'features', label: t('hud.common.features'), title: t('hud.mirror.tabFeaturesTitle') },
  ] as const;
  const typeLower =
    type === 'bodies'
      ? t('hud.mirror.typeBodiesLower')
      : type === 'faces'
        ? t('hud.mirror.typeFacesLower')
        : t('hud.mirror.typeFeaturesLower');

  const referencesRow = (
    <HudPair gap={5} fullWidthInVertical>
      <div style={isVertical ? { flex: '1 1 0%', minWidth: 0 } : { display: 'contents' }}>
        <HudSteps ariaLabel={t('hud.mirror.selectionStepAria')}>
          <span
            data-step-state={objectCount > 0 ? 'done' : pick === 'objects' ? 'active' : 'missing'}
            style={hudStepSegmentStateStyle('solid', pick === 'objects', objectCount > 0, false, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPick('objects')}
              aria-pressed={pick === 'objects'}
              aria-required={objectCount === 0 ? true : undefined}
              style={hudStepHitStateBtnStyle('solid', pick === 'objects', objectCount > 0)}
              title={
                objectCount > 0
                  ? t('hud.mirror.step1Done', { count: objectCount })
                  : type === 'features'
                    ? t('hud.mirror.step1ReqFeatures')
                    : type === 'bodies'
                      ? t('hud.mirror.step1ReqBodies')
                      : t('hud.mirror.step1ReqFaces')
              }
            >
              <HudStepBadge step={1} active={pick === 'objects'} done={objectCount > 0} />
              <span style={hudStepTextStyle}>{objectLabel}</span>
            </button>
            {objectCount > 0 && (
              <button
                type="button"
                aria-label={t('hud.mirror.clearObjects')}
                title={t('hud.mirror.clearObjects')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  clearObjects();
                }}
                style={clearBtnStyle}
              >
                ×
              </button>
            )}
          </span>

          <span
            data-step-state={plane !== null ? 'done' : pick === 'plane' ? 'active' : 'missing'}
            style={hudStepSegmentStateStyle('solid', pick === 'plane', plane !== null, true, isVertical)}
          >
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setPick('plane')}
              aria-pressed={pick === 'plane'}
              aria-required={plane === null ? true : undefined}
              style={hudStepHitStateBtnStyle('solid', pick === 'plane', plane !== null)}
              title={
                plane !== null
                  ? t('hud.mirror.step2Done')
                  : t('hud.mirror.step2Req')
              }
            >
              <HudStepBadge step={2} active={pick === 'plane'} done={plane !== null} />
              <span style={hudStepTextStyle}>{planeLabel(plane)}</span>
            </button>
            {plane !== null && (
              <button
                type="button"
                aria-label={t('hud.mirror.clearPlane')}
                title={t('hud.mirror.clearPlane')}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  clearPlane();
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
        <QuickPlaneButton toolLabel={t('hud.mirror.title')} onLaunch={onQuickPlane} />
      )}
    </HudPair>
  );

  return (
    <>
      {!isPhoneHorizontal && (
        <HudTabs
          ariaLabel={t('hud.mirror.typeAria')}
          activeId={type}
          onChange={(id) => setType(id as MirrorType)}
          tabs={modeTabs}
        />
      )}

      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {referencesRow}
        </div>
      ) : (
        referencesRow
      )}

      {type === 'bodies' && (
        <HudSection title={t('hud.mirror.symmetry')}>
          <HudPair gap={5} fullWidthInVertical>
            <button
              type="button"
              aria-pressed={halfMode}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setHalfMode(!halfMode)}
              title={t('hud.mirror.mirrorHalfTitle')}
              style={adaptiveModeBtnStyle('solid', halfMode, layout, {
                height: 26,
                ...(isVertical ? { flex: '1 1 0%' } : null),
              })}
            >
              {t('hud.mirror.mirrorHalf')}
            </button>
            {halfMode && (
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={flipHalfSide}
                aria-label={t('hud.mirror.flipKeptSideAria')}
                title={t('hud.mirror.flipKeptSideTitle')}
                style={{
                  height: isVertical ? 30 : 26,
                  padding: '0 9px',
                  borderRadius: 6,
                  border: `1px solid ${cssVar('border')}`,
                  background: cssVar('section-bg'),
                  color: cssVar('text'),
                  fontSize: 11.5,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 5,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                <ArrowLeftRight size={12} />
                <span>{halfSide === 1 ? t('hud.mirror.sideA') : t('hud.mirror.sideB')}</span>
              </button>
            )}
          </HudPair>
        </HudSection>
      )}

      <HudSection title={t('hud.common.operation')}>
        <HudSegmented connected ariaLabel={t('hud.mirror.opAria')}>
          {(
            [
              ['join', t('hud.common.join')],
              ['newBody', t('hud.common.newBody')],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={operation === id}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setOperation(id as MirrorOperation)}
              style={adaptiveModeBtnStyle('solid', operation === id, layout, { height: 26 })}
            >
              {label}
            </button>
          ))}
        </HudSegmented>
      </HudSection>

      <HudActions>
        <button
          type="submit"
          disabled={!canCommit}
          style={commitBtnStyle(!canCommit)}
          title={
            canCommit
              ? t('hud.mirror.applyEnter')
              : objectCount === 0 && plane === null
                ? t('hud.mirror.selectBothFirst', { type: typeLower })
                : objectCount === 0
                  ? t('hud.mirror.selectObjectsFirst', { type: typeLower })
                  : t('hud.mirror.pickPlaneFirst')
          }
        >
          {t('common.ok')}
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
