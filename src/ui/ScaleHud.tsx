import React, { useEffect, useRef, useState } from 'react';
import { useScaleStore } from '../solid/scaleSession';
import { useKernelStore } from '../kernel/client';
import { bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudSegmented,
  HudStatusPill,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  adaptiveModeBtnStyle,
  useHudLayout,
} from './ToolHudShell';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { useDisplayLengthUnit } from './UnitLabel';

export function ScaleHud() {
  const active = useScaleStore((s) => s.active);
  if (!active) return null;
  return <ScaleHudInner />;
}

function ScaleHudInner() {
  const active = useScaleStore((s) => s.active);
  const editingId = useScaleStore((s) => s.editingId);
  const pickStep = useScaleStore((s) => s.pickStep);
  const bodies = useScaleStore((s) => s.bodies);
  const mode = useScaleStore((s) => s.mode);
  const factor = useScaleStore((s) => s.factor);
  const sx = useScaleStore((s) => s.sx);
  const sy = useScaleStore((s) => s.sy);
  const sz = useScaleStore((s) => s.sz);
  const anchor = useScaleStore((s) => s.anchor);
  const anchorPoint = useScaleStore((s) => s.anchorPoint);
  const refFace = useScaleStore((s) => s.refFace);
  const deltaDistance = useScaleStore((s) => s.deltaDistance);
  const error = useScaleStore((s) => s.error);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));

  const setPickStep = useScaleStore((s) => s.setPickStep);
  const clearBodies = useScaleStore((s) => s.clearBodies);
  const setMode = useScaleStore((s) => s.setMode);
  const setFactor = useScaleStore((s) => s.setFactor);
  const setAxisFactor = useScaleStore((s) => s.setAxisFactor);
  const setAnchor = useScaleStore((s) => s.setAnchor);
  const clearAnchorPoint = useScaleStore((s) => s.clearAnchorPoint);
  const clearRefFace = useScaleStore((s) => s.clearRefFace);
  const setDeltaDistance = useScaleStore((s) => s.setDeltaDistance);
  const commit = useScaleStore((s) => s.commit);
  const close = useScaleStore((s) => s.close);

  const factorRef = useRef<HTMLInputElement>(null);
  const distRef = useRef<HTMLInputElement>(null);
  const sxRef = useRef<HTMLInputElement>(null);
  const syRef = useRef<HTMLInputElement>(null);
  const szRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!active) return;
    const unbindFactor = bindDraggedInput('scale-factor', () => factorRef.current);
    const unbindDist = bindDraggedInput('scale-distance', () => distRef.current);
    const unbindSx = bindDraggedInput('scale-sx', () => sxRef.current);
    const unbindSy = bindDraggedInput('scale-sy', () => syRef.current);
    const unbindSz = bindDraggedInput('scale-sz', () => szRef.current);
    return () => {
      unbindFactor();
      unbindDist();
      unbindSx();
      unbindSy();
      unbindSz();
    };
  }, [active]);

  const shownError = error || previewError;

  return (
    <ToolHudShell
      category="solid"
      toolId="scale"
      title={editingId ? 'Edit Scale' : 'Scale'}
      verticalWidth={262}
      autoHeight
      onSubmit={() => {
        void commit();
      }}
      onClose={() => close()}
      closeLabel="Cancel scale"
      error={shownError}
    >
      <ScaleHudBody
        pickStep={pickStep}
        bodiesCount={bodies.length}
        mode={mode}
        factor={factor}
        sx={sx}
        sy={sy}
        sz={sz}
        anchor={anchor}
        anchorPoint={anchorPoint}
        refFace={refFace}
        deltaDistance={deltaDistance}
        factorRef={factorRef}
        distRef={distRef}
        sxRef={sxRef}
        syRef={syRef}
        szRef={szRef}
        setPickStep={setPickStep}
        clearBodies={clearBodies}
        setMode={setMode}
        setFactor={setFactor}
        setAxisFactor={setAxisFactor}
        setAnchor={setAnchor}
        clearAnchorPoint={clearAnchorPoint}
        clearRefFace={clearRefFace}
        setDeltaDistance={setDeltaDistance}
      />
    </ToolHudShell>
  );
}

function ScaleHudBody({
  pickStep,
  bodiesCount,
  mode,
  factor,
  sx,
  sy,
  sz,
  anchor,
  anchorPoint,
  refFace,
  deltaDistance,
  factorRef,
  distRef,
  sxRef,
  syRef,
  szRef,
  setPickStep,
  clearBodies,
  setMode,
  setFactor,
  setAxisFactor,
  setAnchor,
  clearAnchorPoint,
  clearRefFace,
  setDeltaDistance,
}: {
  pickStep: 'bodies' | 'anchorPoint' | 'refFace' | 'snapTarget';
  bodiesCount: number;
  mode: 'uniform' | 'nonUniform';
  factor: string;
  sx: string;
  sy: string;
  sz: string;
  anchor: 'center' | 'origin' | 'point';
  anchorPoint: [number, number, number] | null;
  refFace: { bodyId: string; faceName: string; baseDist: number } | null;
  deltaDistance: string;
  factorRef: React.RefObject<HTMLInputElement | null>;
  distRef: React.RefObject<HTMLInputElement | null>;
  sxRef: React.RefObject<HTMLInputElement | null>;
  syRef: React.RefObject<HTMLInputElement | null>;
  szRef: React.RefObject<HTMLInputElement | null>;
  setPickStep: (step: 'bodies' | 'anchorPoint' | 'refFace' | 'snapTarget') => void;
  clearBodies: () => void;
  setMode: (mode: 'uniform' | 'nonUniform') => void;
  setFactor: (val: string, source?: 'type' | 'drag') => void;
  setAxisFactor: (axis: 'sx' | 'sy' | 'sz', val: string, source?: 'type' | 'drag') => void;
  setAnchor: (anchor: 'center' | 'origin' | 'point') => void;
  clearAnchorPoint: () => void;
  clearRefFace: () => void;
  setDeltaDistance: (val: string, source?: 'type' | 'drag') => void;
}) {
  const layout = useHudLayout();
  const displayUnit = useDisplayLengthUnit();
  const [hotField, setHotField] = useState<'factor' | 'dist' | 'sx' | 'sy' | 'sz' | null>(null);

  return (
    <>
      <HudField label="Bodies" hideLabelInHorizontal>
        <HudStatusPill filled={bodiesCount > 0} active={pickStep === 'bodies' && bodiesCount === 0}>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPickStep('bodies')}
            style={{
              height: '100%',
              padding: '0 8px',
              border: 'none',
              background: 'transparent',
              color: bodiesCount > 0 ? cssVar('text') : cssVar('text-muted'),
              fontSize: 12,
              fontWeight: bodiesCount > 0 ? 500 : 400,
              cursor: 'pointer',
              whiteSpace: 'nowrap',
            }}
          >
            {bodiesCount > 0 ? `(${bodiesCount}) selected` : 'Select bodies'}
          </button>
          {bodiesCount > 0 && (
            <button
              type="button"
              aria-label="Clear selected bodies"
              title="Clear selected bodies"
              onMouseDown={(e) => e.preventDefault()}
              onClick={clearBodies}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </HudStatusPill>
      </HudField>

      <HudField label="Type" hideLabelInHorizontal>
        <HudSegmented ariaLabel="Scale type">
          <button
            type="button"
            aria-pressed={mode === 'uniform'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setMode('uniform')}
            style={adaptiveModeBtnStyle('solid', mode === 'uniform', layout)}
          >
            Uniform
          </button>
          <button
            type="button"
            aria-pressed={mode === 'nonUniform'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setMode('nonUniform')}
            style={adaptiveModeBtnStyle('solid', mode === 'nonUniform', layout)}
          >
            X / Y / Z
          </button>
        </HudSegmented>
      </HudField>

      <HudField label="Origin" hideLabelInHorizontal>
        <HudSegmented ariaLabel="Scale origin">
          <button
            type="button"
            aria-pressed={anchor === 'center' && pickStep !== 'anchorPoint'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAnchor('center')}
            style={adaptiveModeBtnStyle('solid', anchor === 'center' && pickStep !== 'anchorPoint', layout)}
          >
            Center
          </button>
          <button
            type="button"
            aria-pressed={anchor === 'point' || pickStep === 'anchorPoint'}
            title="Pick any visible vertex, edge midpoint, line, or sketch point"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAnchor('point')}
            style={adaptiveModeBtnStyle('solid', anchor === 'point' || pickStep === 'anchorPoint', layout)}
          >
            Point
          </button>
          <button
            type="button"
            aria-pressed={anchor === 'origin' && pickStep !== 'anchorPoint'}
            title="World Origin (0, 0, 0)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setAnchor('origin')}
            style={adaptiveModeBtnStyle('solid', anchor === 'origin' && pickStep !== 'anchorPoint', layout)}
          >
            Origin
          </button>
        </HudSegmented>
      </HudField>

      {(anchor === 'point' || pickStep === 'anchorPoint') && (
        <HudStatusPill filled={!!anchorPoint} active={pickStep === 'anchorPoint'}>
          <button
            type="button"
            title={
              anchorPoint
                ? `Start point: (${anchorPoint[0]}, ${anchorPoint[1]}, ${anchorPoint[2]})`
                : 'Click any corner, midpoint, edge, or origin'
            }
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPickStep('anchorPoint')}
            style={{
              flex: 1,
              minWidth: 0,
              height: '100%',
              padding: '0 8px',
              border: 'none',
              background: 'transparent',
              color: anchorPoint ? cssVar('text') : cssVar('accent'),
              fontSize: 11.5,
              cursor: 'pointer',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              textAlign: 'left',
            }}
          >
            {anchorPoint
              ? `Point (${anchorPoint[0]}, ${anchorPoint[1]}, ${anchorPoint[2]})`
              : 'Click a point…'}
          </button>
          {anchorPoint && (
            <button
              type="button"
              aria-label="Reset start point to Center"
              onMouseDown={(e) => e.preventDefault()}
              onClick={clearAnchorPoint}
              style={clearBtnStyle}
            >
              ×
            </button>
          )}
        </HudStatusPill>
      )}

      <HudField label="Reference" hideLabelInHorizontal>
        {refFace ? (
          <HudStatusPill filled active={pickStep === 'snapTarget'}>
            <button
              type="button"
              title="Click any other face or edge to snap this face to it, or type a distance below"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setPickStep('snapTarget')}
              style={{
                flex: 1,
                minWidth: 0,
                height: '100%',
                padding: '0 8px',
                border: 'none',
                background: 'transparent',
                color: cssVar('text'),
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                textAlign: 'left',
              }}
            >
              Face picked
            </button>
            <button
              type="button"
              aria-label="Clear reference face"
              title="Clear reference face"
              onMouseDown={(e) => e.preventDefault()}
              onClick={clearRefFace}
              style={clearBtnStyle}
            >
              ×
            </button>
          </HudStatusPill>
        ) : (
          <button
            type="button"
            aria-pressed={pickStep === 'refFace'}
            title="Pick a face to scale by exact distance or snap to another face/edge"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPickStep(pickStep === 'refFace' ? 'bodies' : 'refFace')}
            style={{
              ...adaptiveModeBtnStyle('solid', pickStep === 'refFace', layout),
              width: '100%',
            }}
          >
            {pickStep === 'refFace' ? 'Click a face…' : 'Pick Face'}
          </button>
        )}
      </HudField>

      {refFace && (
        <HudField label="Distance" hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', hotField === 'dist', layout)}>
            <input
              ref={distRef}
              value={deltaDistance}
              placeholder="0"
              aria-label="Scale face offset distance"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setHotField('dist')}
              onBlur={() => setHotField(null)}
              onChange={(e) => setDeltaDistance(e.target.value, 'type')}
              style={adaptiveInputStyle(layout, 64, deltaDistance)}
            />
            <span style={hudUnitStyle}>{displayUnit}</span>
          </label>
        </HudField>
      )}

      {mode === 'uniform' ? (
        <HudField label="Scale" hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', hotField === 'factor', layout)}>
            <input
              ref={factorRef}
              value={factor}
              placeholder="1"
              aria-label="Scale factor"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setHotField('factor')}
              onBlur={() => setHotField(null)}
              onChange={(e) => setFactor(e.target.value, 'type')}
              style={adaptiveInputStyle(layout, 58, factor)}
            />
            <span style={hudUnitStyle}>×</span>
          </label>
        </HudField>
      ) : (
        <>
          {(
            [
              ['sx', 'Scale X', sx, sxRef, '#ef4444'],
              ['sy', 'Scale Y', sy, syRef, '#22c55e'],
              ['sz', 'Scale Z', sz, szRef, '#3b82f6'],
            ] as const
          ).map(([axis, label, val, refObj, axisColor]) => (
            <HudField key={axis} label={label} hideLabelInHorizontal>
              <label style={adaptiveFieldBoxStyle('solid', hotField === axis, layout)}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: axisColor,
                    flexShrink: 0,
                  }}
                />
                <input
                  ref={refObj}
                  value={val}
                  placeholder="1"
                  aria-label={label}
                  inputMode="decimal"
                  autoComplete="off"
                  spellCheck={false}
                  onFocus={() => setHotField(axis)}
                  onBlur={() => setHotField(null)}
                  onChange={(e) => setAxisFactor(axis, e.target.value, 'type')}
                  style={adaptiveInputStyle(layout, 52, val)}
                />
                <span style={hudUnitStyle}>×</span>
              </label>
            </HudField>
          ))}
        </>
      )}

      <HudActions>
        <button
          type="submit"
          disabled={bodiesCount === 0}
          style={hudCommitBtnStyle('solid', bodiesCount === 0)}
          title="Apply scale (Enter)"
        >
          Apply
        </button>
      </HudActions>
    </>
  );
}

const clearBtnStyle: React.CSSProperties = {
  height: '100%',
  padding: '0 6px 0 4px',
  border: 'none',
  borderLeft: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 14,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
};
