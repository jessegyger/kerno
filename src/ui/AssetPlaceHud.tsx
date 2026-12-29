import { useEffect, useRef, useState } from 'react';
import { FileCode2, Image, Redo2, RotateCcw, Undo2 } from 'lucide-react';
import { useAssetPlaceStore, type AssetTransformSnapshot } from '../sketch/assetPlaceSession';
import { bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudPair,
  HudSegmented,
  HudStatusPill,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { LengthUnitLabel } from './UnitLabel';
import { useT } from '../i18n';

export function AssetPlaceHud() {
  const t = useT();
  const active = useAssetPlaceStore((s) => s.active);
  const step = useAssetPlaceStore((s) => s.step);
  const showOrigin = useAssetPlaceStore((s) => s.showOrigin);
  const kind = useAssetPlaceStore((s) => s.kind);
  const name = useAssetPlaceStore((s) => s.name);
  const editingGroupId = useAssetPlaceStore((s) => s.editingGroupId);
  const widthText = useAssetPlaceStore((s) => s.widthText);
  const heightText = useAssetPlaceStore((s) => s.heightText);
  const scaleText = useAssetPlaceStore((s) => s.scaleText);
  const xText = useAssetPlaceStore((s) => s.xText);
  const yText = useAssetPlaceStore((s) => s.yText);
  const angleText = useAssetPlaceStore((s) => s.angleText);
  const opacity = useAssetPlaceStore((s) => s.opacity);
  const flipX = useAssetPlaceStore((s) => s.flipX);
  const flipY = useAssetPlaceStore((s) => s.flipY);
  const error = useAssetPlaceStore((s) => s.error);
  const canUndo = useAssetPlaceStore((s) => s.canUndo);
  const canRedo = useAssetPlaceStore((s) => s.canRedo);
  const undoSeq = useAssetPlaceStore((s) => s.undoSeq);

  const toggleShowOrigin = useAssetPlaceStore((s) => s.toggleShowOrigin);
  const unlinkGroup = useAssetPlaceStore((s) => s.unlinkGroup);
  const setWidthText = useAssetPlaceStore((s) => s.setWidthText);
  const setHeightText = useAssetPlaceStore((s) => s.setHeightText);
  const setScaleText = useAssetPlaceStore((s) => s.setScaleText);
  const setXText = useAssetPlaceStore((s) => s.setXText);
  const setYText = useAssetPlaceStore((s) => s.setYText);
  const setAngleText = useAssetPlaceStore((s) => s.setAngleText);
  const setOpacity = useAssetPlaceStore((s) => s.setOpacity);
  const toggleFlipX = useAssetPlaceStore((s) => s.toggleFlipX);
  const toggleFlipY = useAssetPlaceStore((s) => s.toggleFlipY);
  const resetAspectRatio = useAssetPlaceStore((s) => s.resetAspectRatio);
  const captureSnapshot = useAssetPlaceStore((s) => s.captureSnapshot);
  const pushUndoSnapshot = useAssetPlaceStore((s) => s.pushUndoSnapshot);
  const undo = useAssetPlaceStore((s) => s.undo);
  const redo = useAssetPlaceStore((s) => s.redo);
  const commit = useAssetPlaceStore((s) => s.commit);
  const close = useAssetPlaceStore((s) => s.close);

  const wRef = useRef<HTMLInputElement>(null);
  const hRef = useRef<HTMLInputElement>(null);
  const sRef = useRef<HTMLInputElement>(null);
  const xRef = useRef<HTMLInputElement>(null);
  const yRef = useRef<HTMLInputElement>(null);
  const aRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState<'w' | 'h' | 's' | 'x' | 'y' | 'a' | null>(null);
  const burstBeforeRef = useRef<AssetTransformSnapshot | null>(null);
  const burstRecordedRef = useRef(false);

  useEffect(() => {
    burstBeforeRef.current = hot ? captureSnapshot() : null;
    burstRecordedRef.current = false;
  }, [undoSeq]);

  const beginFieldBurst = (field: 'w' | 'h' | 's' | 'x' | 'y' | 'a') => {
    setHot(field);
    burstBeforeRef.current = captureSnapshot();
    burstRecordedRef.current = false;
  };

  const endFieldBurst = () => {
    setHot(null);
    if (burstBeforeRef.current && !burstRecordedRef.current) {
      pushUndoSnapshot(burstBeforeRef.current);
    }
    burstBeforeRef.current = null;
    burstRecordedRef.current = false;
  };

  const applyBurstChange = (fn: () => void) => {
    if (!burstBeforeRef.current) {
      burstBeforeRef.current = captureSnapshot();
      burstRecordedRef.current = false;
    }
    fn();
    if (!burstRecordedRef.current && burstBeforeRef.current) {
      const before = burstBeforeRef.current;
      const cur = captureSnapshot();
      const changed =
        Math.abs(cur.center[0] - before.center[0]) > 1e-6 ||
        Math.abs(cur.center[1] - before.center[1]) > 1e-6 ||
        Math.abs(cur.widthMm - before.widthMm) > 1e-6 ||
        Math.abs(cur.heightMm - before.heightMm) > 1e-6 ||
        Math.abs(cur.angleDeg - before.angleDeg) > 1e-6 ||
        Math.abs(cur.opacity - before.opacity) > 1e-6;
      if (changed) {
        pushUndoSnapshot(before);
        burstRecordedRef.current = true;
      }
    }
  };

  useEffect(() => {
    if (!active || step !== 'adjust') return;
    const u1 = bindDraggedInput('asset-width', () => wRef.current);
    const u2 = bindDraggedInput('asset-height', () => hRef.current);
    const u3 = bindDraggedInput('asset-scale', () => sRef.current);
    const u4 = bindDraggedInput('asset-x', () => xRef.current);
    const u5 = bindDraggedInput('asset-y', () => yRef.current);
    const u6 = bindDraggedInput('asset-angle', () => aRef.current);
    return () => {
      u1();
      u2();
      u3();
      u4();
      u5();
      u6();
    };
  }, [active, step]);

  if (!active) return null;

  const baseTitle = kind === 'svg' ? t('hudB.assetPlace.placeSvg') : t('hudB.assetPlace.placeImage');
  const titleIcon = kind === 'svg' ? <FileCode2 size={14} /> : <Image size={14} />;

  if (step === 'pick-plane') {
    return (
      <ToolHudShell
        as="div"
        category="sketch"
        icon={titleIcon}
        title={`${baseTitle}: ${name}`}
        onClose={close}
        closeLabel={t('hudB.assetPlace.cancel')}
      >
        <HudStatusPill active filled>
          <span style={{ fontSize: 12 }}>
            {showOrigin
              ? t('hudB.assetPlace.pickWithOrigin')
              : t('hudB.assetPlace.pickNoOrigin')}
          </span>
        </HudStatusPill>
        <HudActions>
          <button
            type="button"
            onClick={toggleShowOrigin}
            style={hudModeBtnStyle('sketch', showOrigin)}
            title={t('hudB.assetPlace.toggleOriginTip')}
          >
            {showOrigin ? t('hudB.assetPlace.hideOrigin') : t('hudB.assetPlace.showOrigin')}
          </button>
        </HudActions>
      </ToolHudShell>
    );
  }

  return (
    <ToolHudShell
      category="sketch"
      icon={titleIcon}
      title={baseTitle}
      onSubmit={commit}
      onClose={close}
      closeLabel={t('hudB.assetPlace.cancel')}
      error={error}
    >
      <AssetPlaceAdjustBody
        kind={kind}
        editingGroupId={editingGroupId}
        widthText={widthText}
        heightText={heightText}
        scaleText={scaleText}
        xText={xText}
        yText={yText}
        angleText={angleText}
        opacity={opacity}
        flipX={flipX}
        flipY={flipY}
        canUndo={canUndo}
        canRedo={canRedo}
        hot={hot}
        sRef={sRef}
        wRef={wRef}
        hRef={hRef}
        xRef={xRef}
        yRef={yRef}
        aRef={aRef}
        beginFieldBurst={beginFieldBurst}
        endFieldBurst={endFieldBurst}
        applyBurstChange={applyBurstChange}
        captureSnapshot={captureSnapshot}
        pushUndoSnapshot={pushUndoSnapshot}
        burstBeforeRef={burstBeforeRef}
        burstRecordedRef={burstRecordedRef}
        undo={undo}
        redo={redo}
        resetAspectRatio={resetAspectRatio}
        unlinkGroup={unlinkGroup}
        setScaleText={setScaleText}
        setWidthText={setWidthText}
        setHeightText={setHeightText}
        setXText={setXText}
        setYText={setYText}
        setAngleText={setAngleText}
        setOpacity={setOpacity}
        toggleFlipX={toggleFlipX}
        toggleFlipY={toggleFlipY}
      />
    </ToolHudShell>
  );
}

function AssetPlaceAdjustBody({
  kind,
  editingGroupId,
  widthText,
  heightText,
  scaleText,
  xText,
  yText,
  angleText,
  opacity,
  flipX,
  flipY,
  canUndo,
  canRedo,
  hot,
  sRef,
  wRef,
  hRef,
  xRef,
  yRef,
  aRef,
  beginFieldBurst,
  endFieldBurst,
  applyBurstChange,
  captureSnapshot,
  pushUndoSnapshot,
  burstBeforeRef,
  burstRecordedRef,
  undo,
  redo,
  resetAspectRatio,
  unlinkGroup,
  setScaleText,
  setWidthText,
  setHeightText,
  setXText,
  setYText,
  setAngleText,
  setOpacity,
  toggleFlipX,
  toggleFlipY,
}: {
  kind: 'svg' | 'image';
  editingGroupId: string | null;
  widthText: string;
  heightText: string;
  scaleText: string;
  xText: string;
  yText: string;
  angleText: string;
  opacity: number;
  flipX: boolean;
  flipY: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hot: 'w' | 'h' | 's' | 'x' | 'y' | 'a' | null;
  sRef: React.RefObject<HTMLInputElement | null>;
  wRef: React.RefObject<HTMLInputElement | null>;
  hRef: React.RefObject<HTMLInputElement | null>;
  xRef: React.RefObject<HTMLInputElement | null>;
  yRef: React.RefObject<HTMLInputElement | null>;
  aRef: React.RefObject<HTMLInputElement | null>;
  beginFieldBurst: (field: 'w' | 'h' | 's' | 'x' | 'y' | 'a') => void;
  endFieldBurst: () => void;
  applyBurstChange: (fn: () => void) => void;
  captureSnapshot: () => AssetTransformSnapshot;
  pushUndoSnapshot: (snap: AssetTransformSnapshot) => void;
  burstBeforeRef: React.MutableRefObject<AssetTransformSnapshot | null>;
  burstRecordedRef: React.MutableRefObject<boolean>;
  undo: () => void;
  redo: () => void;
  resetAspectRatio: () => void;
  unlinkGroup: () => void;
  setScaleText: (v: string) => void;
  setWidthText: (v: string) => void;
  setHeightText: (v: string) => void;
  setXText: (v: string) => void;
  setYText: (v: string) => void;
  setAngleText: (v: string) => void;
  setOpacity: (v: number) => void;
  toggleFlipX: () => void;
  toggleFlipY: () => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';

  return (
    <>
      <HudPair>
        <button
          type="button"
          onClick={undo}
          disabled={!canUndo}
          title={t('hudB.assetPlace.undoTip')}
          aria-label={t('hudB.assetPlace.undo')}
          style={{
            ...hudModeBtnStyle('sketch', false),
            opacity: canUndo ? 1 : 0.4,
            cursor: canUndo ? 'pointer' : 'default',
            display: 'inline-flex',
            alignItems: 'center',
            padding: '0 6px',
          }}
        >
          <Undo2 size={13} />
        </button>
        <button
          type="button"
          onClick={redo}
          disabled={!canRedo}
          title={t('hudB.assetPlace.redoTip')}
          aria-label={t('hudB.assetPlace.redo')}
          style={{
            ...hudModeBtnStyle('sketch', false),
            opacity: canRedo ? 1 : 0.4,
            cursor: canRedo ? 'pointer' : 'default',
            display: 'inline-flex',
            alignItems: 'center',
            padding: '0 6px',
          }}
        >
          <Redo2 size={13} />
        </button>
        <button
          type="button"
          onClick={resetAspectRatio}
          title={t('hudB.assetPlace.resetAspectTip')}
          style={{
            ...hudModeBtnStyle('sketch', false),
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            ...(isVertical ? { flex: 1, justifyContent: 'center' } : null),
          }}
        >
          <RotateCcw size={12} />
          <span>{t('hudB.assetPlace.resetAspect')}</span>
        </button>
      </HudPair>

      <HudField label={t('hudB.assetPlace.scale')} title={t('hudB.assetPlace.uniformScaleTip')} hideLabelInHorizontal>
        <label style={adaptiveFieldBoxStyle('sketch', hot === 's', layout)} title={t('hudB.assetPlace.uniformScaleTip')}>
          {!isVertical && <span style={{ paddingLeft: 7, fontSize: 10.5, opacity: 0.7 }}>{t('hudB.assetPlace.scale')}</span>}
          <VariableOfferInput
            ref={sRef}
            value={scaleText}
            aria-label={t('hudB.assetPlace.scaleAria')}
            inputMode="decimal"
            onFocus={() => beginFieldBurst('s')}
            onBlur={endFieldBurst}
            onChange={(e) => applyBurstChange(() => setScaleText(e.target.value))}
            style={adaptiveInputStyle(layout, 46, scaleText)}
          />
          <span style={hudUnitStyle}>%</span>
        </label>
      </HudField>

      <HudField label={t('hudB.prim.width')} title={t('hudB.assetPlace.widthMmTip')} hideLabelInHorizontal>
        <label style={adaptiveFieldBoxStyle('sketch', hot === 'w', layout)} title={t('hudB.assetPlace.widthMmTip')}>
          {!isVertical && <span style={{ paddingLeft: 7, fontSize: 10.5, opacity: 0.7 }}>{t('hudB.assetPlace.wShort')}</span>}
          <VariableOfferInput
            ref={wRef}
            value={widthText}
            aria-label={t('hudB.assetPlace.widthAria')}
            inputMode="decimal"
            onFocus={() => beginFieldBurst('w')}
            onBlur={endFieldBurst}
            onChange={(e) => applyBurstChange(() => setWidthText(e.target.value))}
            style={adaptiveInputStyle(layout, 50, widthText)}
          />
          <LengthUnitLabel style={hudUnitStyle} />
        </label>
      </HudField>

      <HudField label={t('hudB.prim.height')} title={t('hudB.assetPlace.heightMmTip')} hideLabelInHorizontal>
        <label style={adaptiveFieldBoxStyle('sketch', hot === 'h', layout)} title={t('hudB.assetPlace.heightMmTip')}>
          {!isVertical && <span style={{ paddingLeft: 7, fontSize: 10.5, opacity: 0.7 }}>{t('hudB.assetPlace.hShort')}</span>}
          <VariableOfferInput
            ref={hRef}
            value={heightText}
            aria-label={t('hudB.assetPlace.heightAria')}
            inputMode="decimal"
            onFocus={() => beginFieldBurst('h')}
            onBlur={endFieldBurst}
            onChange={(e) => applyBurstChange(() => setHeightText(e.target.value))}
            style={adaptiveInputStyle(layout, 50, heightText)}
          />
          <LengthUnitLabel style={hudUnitStyle} />
        </label>
      </HudField>

      <HudField label="X" title={t('hudB.assetPlace.xPosTip')} hideLabelInHorizontal>
        <label style={adaptiveFieldBoxStyle('sketch', hot === 'x', layout)} title={t('hudB.assetPlace.xPosTip')}>
          {!isVertical && <span style={{ paddingLeft: 7, fontSize: 10.5, opacity: 0.7 }}>X</span>}
          <VariableOfferInput
            ref={xRef}
            value={xText}
            aria-label={t('hudB.assetPlace.xPosAria')}
            inputMode="decimal"
            onFocus={() => beginFieldBurst('x')}
            onBlur={endFieldBurst}
            onChange={(e) => applyBurstChange(() => setXText(e.target.value))}
            style={adaptiveInputStyle(layout, 46, xText)}
          />
          <LengthUnitLabel style={hudUnitStyle} />
        </label>
      </HudField>

      <HudField label="Y" title={t('hudB.assetPlace.yPosTip')} hideLabelInHorizontal>
        <label style={adaptiveFieldBoxStyle('sketch', hot === 'y', layout)} title={t('hudB.assetPlace.yPosTip')}>
          {!isVertical && <span style={{ paddingLeft: 7, fontSize: 10.5, opacity: 0.7 }}>Y</span>}
          <VariableOfferInput
            ref={yRef}
            value={yText}
            aria-label={t('hudB.assetPlace.yPosAria')}
            inputMode="decimal"
            onFocus={() => beginFieldBurst('y')}
            onBlur={endFieldBurst}
            onChange={(e) => applyBurstChange(() => setYText(e.target.value))}
            style={adaptiveInputStyle(layout, 46, yText)}
          />
          <LengthUnitLabel style={hudUnitStyle} />
        </label>
      </HudField>

      <HudField label={t('hudB.pattern.angle')} title={t('hudB.assetPlace.rotAngleTip')} hideLabelInHorizontal>
        <label style={adaptiveFieldBoxStyle('sketch', hot === 'a', layout)} title={t('hudB.assetPlace.rotAngleTip')}>
          {!isVertical && <span style={{ paddingLeft: 7, fontSize: 10.5, opacity: 0.7 }}>∠</span>}
          <VariableOfferInput
            ref={aRef}
            value={angleText}
            aria-label={t('hudB.assetPlace.rotAngleAria')}
            inputMode="decimal"
            onFocus={() => beginFieldBurst('a')}
            onBlur={endFieldBurst}
            onChange={(e) => applyBurstChange(() => setAngleText(e.target.value))}
            style={adaptiveInputStyle(layout, 44, angleText)}
          />
          <span style={hudUnitStyle}>°</span>
        </label>
      </HudField>

      {kind === 'image' ? (
        <>
          <HudField label={t('hudB.assetPlace.opacity')} title={t('hudB.assetPlace.opacityTip')} hideLabelInHorizontal>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 11.5,
              }}
              title={t('hudB.assetPlace.opacityTip')}
            >
              {!isVertical && <span>{t('hudB.assetPlace.opacity')}</span>}
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                value={Math.round(opacity * 100)}
                onPointerDown={() => {
                  burstBeforeRef.current = captureSnapshot();
                  burstRecordedRef.current = false;
                }}
                onChange={(e) => applyBurstChange(() => setOpacity(Number(e.target.value) / 100))}
                onPointerUp={() => {
                  if (burstBeforeRef.current && !burstRecordedRef.current) {
                    pushUndoSnapshot(burstBeforeRef.current);
                  }
                  burstBeforeRef.current = null;
                  burstRecordedRef.current = false;
                }}
                style={{ width: isVertical ? 96 : 64 }}
              />
            </label>
          </HudField>
          <HudSegmented>
            <button
              type="button"
              onClick={toggleFlipX}
              style={adaptiveModeBtnStyle('sketch', flipX, layout)}
              title={t('hudB.assetPlace.flipHTip')}
            >
              {t('hudB.assetPlace.flipH')}
            </button>
            <button
              type="button"
              onClick={toggleFlipY}
              style={adaptiveModeBtnStyle('sketch', flipY, layout)}
              title={t('hudB.assetPlace.flipVTip')}
            >
              {t('hudB.assetPlace.flipV')}
            </button>
          </HudSegmented>
        </>
      ) : null}

      <HudActions>
        {editingGroupId ? (
          <button
            type="button"
            onClick={unlinkGroup}
            style={hudModeBtnStyle('sketch', false)}
            title={t('hudB.assetPlace.unlinkTip')}
          >
            {t('hudB.assetPlace.unlinkGroup')}
          </button>
        ) : null}

        <button type="submit" style={hudCommitBtnStyle('sketch')} title={t('hudB.assetPlace.applyTip')}>
          {editingGroupId
            ? t('hudB.assetPlace.updateSvg')
            : kind === 'svg'
              ? t('hudB.assetPlace.applyLines')
              : t('hudB.assetPlace.placeCanvas')}
        </button>
      </HudActions>
    </>
  );
}
