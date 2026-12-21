import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import {
  type ConcentricWallInfo,
  detectConcentricWallPairs,
  filletCornerAvailability,
} from '../solid/filletGizmo';
import { useFilletStore } from '../solid/filletSession';
import type {
  ConcentricWallRef,
  FilletContinuity,
  FilletCornerFlavor,
  FilletType,
  VertexTargetRef,
} from '../solid/fillet';
import { switchFilletToChamfer } from '../solid/filletChamferSwitch';
import { VertexSetbacksHud } from './VertexSetbacksHud';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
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
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { formatLength } from '../core/expressions/units';
import { useDisplayLengthUnit } from './UnitLabel';
import { useToolDockStore } from './toolDockStore';

export function FilletHud() {
  const active = useFilletStore((s) => s.active);
  if (!active) return null;
  return <FilletHudInner />;
}

function FilletHudInner() {
  const active = useFilletStore((s) => s.active);
  const radius = useFilletStore((s) => s.radius);
  const filletType = useFilletStore((s) => s.filletType);
  const radiusEnd = useFilletStore((s) => s.radiusEnd);
  const continuity = useFilletStore((s) => s.continuity);
  const cornerFlavor = useFilletStore((s) => s.cornerFlavor);
  const concentricWall = useFilletStore((s) => s.concentricWall);
  const concentricWallRef = useFilletStore((s) => s.concentricWallRef);
  const edges = useFilletStore((s) => s.edges);
  const vertices = useFilletStore((s) => s.vertices);
  const error = useFilletStore((s) => s.error);
  const limitWarning = useFilletStore((s) => s.limitWarning);
  const maxRadiusMm = useFilletStore((s) => s.maxRadiusMm);
  const atMaxLimit = useFilletStore((s) => s.atMaxLimit);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const solids = useKernelStore((s) => s.solids);
  const { canMitre, canSetback } = useMemo(() => filletCornerAvailability(edges, solids), [edges, solids]);
  const wallInfo = useMemo(() => detectConcentricWallPairs(edges, solids), [edges, solids]);
  const setRadius = useFilletStore((s) => s.setRadius);
  const setFilletType = useFilletStore((s) => s.setFilletType);
  const setRadiusEnd = useFilletStore((s) => s.setRadiusEnd);
  const setContinuity = useFilletStore((s) => s.setContinuity);
  const setCornerFlavor = useFilletStore((s) => s.setCornerFlavor);
  const setConcentricWall = useFilletStore((s) => s.setConcentricWall);
  const swapConcentricWallRef = useFilletStore((s) => s.swapConcentricWallRef);
  const setVertexEdgeDistances = useFilletStore((s) => s.setVertexEdgeDistances);
  const vertexSnapEnabled = useFilletStore((s) => s.vertexSnapEnabled);
  const toggleVertexSnap = useFilletStore((s) => s.toggleVertexSnap);
  const commit = useFilletStore((s) => s.commit);
  const close = useFilletStore((s) => s.close);
  const shownError = error || limitWarning || previewError;
  const isVertexMode = vertices.length > 0 && edges.length === 0;

  const radiusRef = useRef<HTMLInputElement>(null);
  const radiusEndRef = useRef<HTMLInputElement>(null);
  const radiusTyped = useFilletStore((s) => s.radiusTyped);
  const [radiusHot, setRadiusHot] = useState(false);

  useEffect(() => {
    if (!active) return;
    useToolDockStore.getState().clearToolSize('fillet');
    const unbindStart = bindDraggedInput('fillet-radius', () => radiusRef.current);
    const unbindEnd = bindDraggedInput('fillet-radius-end', () => radiusEndRef.current);
    return () => {
      unbindStart();
      unbindEnd();
    };
  }, [active]);

  useEffect(() => {
    if (!active || solids.length === 0) return;
    if (cornerFlavor === 'mitre' && !canMitre) setCornerFlavor('patch');
    else if (cornerFlavor === 'setback' && !canSetback) setCornerFlavor('patch');
  }, [active, solids.length, cornerFlavor, canMitre, canSetback, setCornerFlavor]);

  useEffect(() => {
    if (!active || solids.length === 0) return;
    if (concentricWall && wallInfo.pairCount === 0) setConcentricWall(false);
  }, [active, solids.length, concentricWall, wallInfo.pairCount, setConcentricWall]);

  useLayoutEffect(() => {
    const hasSelection = edges.length > 0 || vertices.length > 0;
    if (!active || radiusTyped || !hasSelection) return;
    autoFocusSelect(radiusRef.current);
  }, [active, radius, radiusTyped, edges.length, vertices.length]);

  return (
    <ToolHudShell
      category="solid"
      toolId="fillet"
      title={isVertexMode ? 'Fillet Vertex' : 'Fillet'}
      verticalWidth={268}
      autoHeight
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel fillet"
      error={shownError}
    >
      <FilletHudBody
        edgesCount={edges.length}
        vertices={vertices}
        radius={radius}
        filletType={filletType}
        radiusEnd={radiusEnd}
        continuity={continuity}
        cornerFlavor={cornerFlavor}
        concentricWall={concentricWall}
        concentricWallRef={concentricWallRef}
        wallInfo={wallInfo}
        canMitre={canMitre}
        canSetback={canSetback}
        maxRadiusMm={maxRadiusMm}
        atMaxLimit={atMaxLimit}
        radiusHot={radiusHot}
        radiusRef={radiusRef}
        radiusEndRef={radiusEndRef}
        snapEnabled={vertexSnapEnabled}
        setRadiusHot={setRadiusHot}
        setRadius={setRadius}
        setFilletType={setFilletType}
        setRadiusEnd={setRadiusEnd}
        setContinuity={setContinuity}
        setCornerFlavor={setCornerFlavor}
        setConcentricWall={setConcentricWall}
        swapConcentricWallRef={swapConcentricWallRef}
        setVertexEdgeDistances={setVertexEdgeDistances}
        toggleVertexSnap={toggleVertexSnap}
      />
    </ToolHudShell>
  );
}

function FilletHudBody({
  edgesCount,
  vertices,
  radius,
  filletType,
  radiusEnd,
  continuity,
  cornerFlavor,
  concentricWall,
  concentricWallRef,
  wallInfo,
  canMitre,
  canSetback,
  maxRadiusMm,
  atMaxLimit,
  radiusHot,
  radiusRef,
  radiusEndRef,
  snapEnabled,
  setRadiusHot,
  setRadius,
  setFilletType,
  setRadiusEnd,
  setContinuity,
  setCornerFlavor,
  setConcentricWall,
  swapConcentricWallRef,
  setVertexEdgeDistances,
  toggleVertexSnap,
}: {
  edgesCount: number;
  vertices: VertexTargetRef[];
  radius: string;
  filletType: FilletType;
  radiusEnd: string;
  continuity: FilletContinuity;
  cornerFlavor: FilletCornerFlavor;
  concentricWall: boolean;
  concentricWallRef: ConcentricWallRef;
  wallInfo: ConcentricWallInfo;
  canMitre: boolean;
  canSetback: boolean;
  maxRadiusMm: number | null;
  atMaxLimit: boolean;
  radiusHot: boolean;
  radiusRef: React.RefObject<HTMLInputElement | null>;
  radiusEndRef: React.RefObject<HTMLInputElement | null>;
  snapEnabled: boolean;
  setRadiusHot: (hot: boolean) => void;
  setRadius: (value: string, source: 'type' | 'drag') => void;
  setFilletType: (filletType: FilletType) => void;
  setRadiusEnd: (value: string, source?: 'type' | 'drag') => void;
  setContinuity: (continuity: FilletContinuity) => void;
  setCornerFlavor: (cornerFlavor: FilletCornerFlavor) => void;
  setConcentricWall: (on: boolean) => void;
  swapConcentricWallRef: () => void;
  setVertexEdgeDistances: (index: number, distances: number[] | undefined) => void;
  toggleVertexSnap: () => void;
}) {
  const layout = useHudLayout();
  const tangentChain = useFilletStore((s) => s.tangentChain);
  const setTangentChain = useFilletStore((s) => s.setTangentChain);
  const fullness = useFilletStore((s) => s.fullness);
  const setFullness = useFilletStore((s) => s.setFullness);
  const printFlip = useFilletStore((s) => s.printFlip);
  const togglePrintFlip = useFilletStore((s) => s.togglePrintFlip);
  const printAngle = useFilletStore((s) => s.printAngle);
  const setPrintAngle = useFilletStore((s) => s.setPrintAngle);
  const clearEdges = useFilletStore((s) => s.clearEdges);
  const clearVertices = useFilletStore((s) => s.clearVertices);
  const displayUnit = useDisplayLengthUnit();
  const [radiusEndHot, setRadiusEndHot] = useState(false);
  const isVertexMode = vertices.length > 0 && edgesCount === 0;
  const verticesCount = vertices.length;
  const parsedRadius = Number.parseFloat(radius.replace(/(mm|cm|in)$/i, '').trim());
  const radiusScaleMm = /mm$/i.test(radius.trim())
    ? 1
    : /cm$/i.test(radius.trim())
      ? 10
      : /in$/i.test(radius.trim())
        ? 25.4
        : displayUnit === 'cm'
          ? 10
          : displayUnit === 'in'
            ? 25.4
            : 1;
  const baseRadiusMm = Number.isFinite(parsedRadius) && parsedRadius > 0 ? parsedRadius * radiusScaleMm : 0;
  const totalSelected = edgesCount + verticesCount;
  const selectionLabel =
    totalSelected === 0
      ? 'Click edges or corners to select'
      : atMaxLimit && maxRadiusMm && maxRadiusMm > 0
        ? `Max ${formatLength(maxRadiusMm, displayUnit)}`
        : edgesCount > 0 && verticesCount > 0
          ? `${edgesCount} edge${edgesCount === 1 ? '' : 's'}, ${verticesCount} corner${verticesCount === 1 ? '' : 's'}`
          : verticesCount > 0
            ? `${verticesCount} corner${verticesCount === 1 ? '' : 's'} selected`
            : `${edgesCount} edge${edgesCount === 1 ? '' : 's'} selected`;
  return (
    <>
      <HudSegmented ariaLabel="Edge operation">
        <button
          type="button"
          aria-pressed={true}
          onMouseDown={(event) => event.preventDefault()}
          style={adaptiveModeBtnStyle('solid', true, layout)}
        >
          Fillet
        </button>
        <button
          type="button"
          aria-pressed={false}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => switchFilletToChamfer()}
          style={adaptiveModeBtnStyle('solid', false, layout)}
        >
          Chamfer
        </button>
      </HudSegmented>

      <HudStatusPill filled={totalSelected > 0} active={totalSelected === 0}>
        <span
          style={{
            fontSize: 12,
            color: totalSelected > 0 ? cssVar('text') : cssVar('text-muted'),
            padding: layout === 'vertical' ? 0 : '0 6px',
          }}
        >
          {selectionLabel}
        </span>
        {totalSelected > 0 ? (
          <button
            type="button"
            aria-label="Clear selected edges"
            title="Clear selection"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              clearEdges();
              clearVertices();
            }}
            style={{
              width: 20,
              height: 20,
              padding: 0,
              marginRight: 3,
              border: 'none',
              borderRadius: 4,
              background: 'transparent',
              color: cssVar('text-muted'),
              fontSize: 14,
              lineHeight: 1,
              cursor: 'pointer',
            }}
          >
            ×
          </button>
        ) : null}
      </HudStatusPill>

      {!isVertexMode && (
        <HudField label="Type" hideLabelInHorizontal>
          <HudSegmented ariaLabel="Fillet radius type">
            {(
              [
                ['constant', 'Constant', 'Constant radius along the entire edge'],
                ['chordLength', 'Chord', 'Constant surface width (chord) across the blend even when face angles vary'],
                ['variable', 'Variable', 'Taper smoothly from Start R to End R along the edge'],
              ] as const
            ).map(([id, label, tooltip]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filletType === id}
                title={tooltip}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setFilletType(id)}
                style={adaptiveModeBtnStyle('solid', filletType === id, layout)}
              >
                {label}
              </button>
            ))}
          </HudSegmented>
        </HudField>
      )}

      <HudField
        label={
          filletType === 'chordLength'
            ? 'Chord'
            : filletType === 'variable'
              ? 'Start R'
              : concentricWall && wallInfo.pairCount > 0
                ? concentricWallRef === 'inner'
                  ? 'Inner R'
                  : 'Outer R'
                : 'Radius'
        }
        hideLabelInHorizontal
      >
        <label style={adaptiveFieldBoxStyle('solid', radiusHot, layout)}>
          <VariableOfferInput
            ref={radiusRef}
            value={radius.replace(/mm$/i, '')}
            placeholder="0"
            aria-label={filletType === 'chordLength' ? 'Fillet chord length' : 'Fillet radius'}
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            onFocus={() => setRadiusHot(true)}
            onBlur={() => setRadiusHot(false)}
            onChange={(event) => setRadius(event.target.value, 'type')}
            style={adaptiveInputStyle(layout, 52, radius.replace(/mm$/i, ''))}
          />
          <span style={unitStyle}>
            {displayUnit} {filletType === 'chordLength' ? 'C' : 'R'}
          </span>
          {atMaxLimit && (
            <span
              title={maxRadiusMm && maxRadiusMm > 0 ? `Clamped to max valid radius (${formatLength(maxRadiusMm, displayUnit)})` : 'At max valid radius'}
              style={{
                fontSize: 9.5,
                fontWeight: 700,
                letterSpacing: '0.04em',
                padding: '1px 5px',
                borderRadius: 4,
                background: 'rgba(245, 158, 11, 0.2)',
                border: '1px solid rgba(245, 158, 11, 0.45)',
                color: '#f59e0b',
                marginLeft: 4,
                flexShrink: 0,
              }}
            >
              MAX
            </span>
          )}
        </label>
      </HudField>

      {!isVertexMode && filletType === 'variable' && (
        <HudField label="End R" hideLabelInHorizontal>
          <label style={adaptiveFieldBoxStyle('solid', radiusEndHot, layout)}>
            <VariableOfferInput
              ref={radiusEndRef}
              value={radiusEnd.replace(/mm$/i, '')}
              placeholder="2"
              aria-label="Fillet end radius"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setRadiusEndHot(true)}
              onBlur={() => setRadiusEndHot(false)}
              onChange={(event) => setRadiusEnd(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 52, radiusEnd.replace(/mm$/i, ''))}
            />
            <span style={unitStyle}>{displayUnit} R2</span>
          </label>
        </HudField>
      )}

      {!isVertexMode && (
        <>
          <div
            style={{
              display: 'flex',
              flexDirection: layout === 'vertical' ? 'column' : 'row',
              alignItems: layout === 'vertical' ? 'stretch' : 'center',
              gap: layout === 'vertical' ? 4 : 6,
              width: layout === 'vertical' ? '100%' : 'auto',
            }}
          >
            {layout === 'vertical' && (
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  letterSpacing: '0.04em',
                  textTransform: 'uppercase',
                  color: cssVar('text-muted'),
                  paddingLeft: 1,
                }}
              >
                Profile
              </span>
            )}
            <HudSegmented ariaLabel="Fillet profile flavor">
              {(
                [
                  ['circular', 'Circ'],
                  ['G2', 'G2'],
                  ['G3', 'G3'],
                  ['print', 'Printable'],
                  ['custom', 'Custom'],
                ] as const
              ).map(([id, label]) => {
                const disabled = filletType === 'variable' && id !== 'circular';
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={continuity === id}
                    title={
                      disabled
                        ? 'Variable radius supports Circular profile only'
                        : id === 'circular'
                          ? 'Rolling-ball circular arc (G1 tangent-continuous)'
                          : id === 'G2'
                            ? 'Curvature-continuous "squircle" blend — smooth reflections with no highlight crease'
                            : id === 'G3'
                              ? 'Ultra-smooth G3 blend — continuous rate of curvature change for Class-A surfaces (best for smaller radii)'
                              : id === 'print'
                                ? '3D-Print support-free hybrid fillet — 45° chamfer into a tangent circular radius (no overhang > 45°)'
                                : 'Custom tangency weight — adjust blend fullness continuously from flatter (0.25) to fuller (1.65)'
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setContinuity(id)}
                    style={{
                      ...adaptiveModeBtnStyle('solid', continuity === id, layout),
                      padding: layout === 'vertical' ? '0 7px' : undefined,
                      fontSize: layout === 'vertical' ? 11.5 : undefined,
                      flex: layout === 'vertical' ? (id === 'print' ? '1.35 1 auto' : '1 1 auto') : '0 0 auto',
                      whiteSpace: 'nowrap',
                      opacity: disabled ? 0.4 : 1,
                      cursor: disabled ? 'default' : 'pointer',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </HudSegmented>
          </div>

          {continuity === 'print' && filletType !== 'variable' && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                width: layout === 'vertical' ? '100%' : 'auto',
              }}
            >
              <button
                type="button"
                aria-pressed={printFlip}
                title="Flip which adjacent face gets the angled chamfer"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => togglePrintFlip()}
                style={{
                  ...adaptiveModeBtnStyle('solid', printFlip, layout),
                  padding: '0 10px',
                  fontSize: layout === 'vertical' ? 11.5 : undefined,
                  whiteSpace: 'nowrap',
                  flex: '0 0 auto',
                }}
              >
                Flip
              </button>
              <label
                style={{
                  ...adaptiveFieldBoxStyle('solid', false, layout),
                  width: 'auto',
                  flex: '0 0 auto',
                  gap: 2,
                }}
                title="Chamfer angle from the bed face (15°–75°, default 45°; Shift+click arrows for 1°)"
              >
                <span style={{ fontSize: 10.5, color: cssVar('text-muted'), paddingLeft: 4 }}>Angle</span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={printAngle}
                  aria-label="Printable chamfer angle"
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) setPrintAngle(v);
                  }}
                  style={{
                    ...adaptiveInputStyle(layout, 28, String(printAngle)),
                    width: 30,
                    textAlign: 'right',
                    paddingRight: 0,
                  }}
                />
                <span style={unitStyle}>°</span>
                <span style={angleStepperWrapStyle}>
                  <button
                    type="button"
                    aria-label="Increase chamfer angle"
                    title="Increase angle (Shift for +1°)"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => setPrintAngle(printAngle + (e.shiftKey ? 1 : 5))}
                    style={angleStepperBtnStyle}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    aria-label="Decrease chamfer angle"
                    title="Decrease angle (Shift for -1°)"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => setPrintAngle(printAngle - (e.shiftKey ? 1 : 5))}
                    style={angleStepperBtnStyle}
                  >
                    ▼
                  </button>
                </span>
              </label>
            </div>
          )}

          {continuity === 'custom' && filletType !== 'variable' && (
            <HudField label="Weight" hideLabelInHorizontal>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  width: layout === 'vertical' ? '100%' : 148,
                  minWidth: 120,
                }}
              >
                <input
                  type="range"
                  min={0.25}
                  max={1.65}
                  step={0.05}
                  value={Math.min(1.65, fullness)}
                  aria-label="Tangency weight"
                  title="Tangency weight: < 1.0 flatter, 1.0 balanced, > 1.0 fuller (double-click number to reset)"
                  onChange={(e) => setFullness(Number(e.target.value))}
                  style={{
                    flex: 1,
                    minWidth: 70,
                    margin: 0,
                    cursor: 'pointer',
                    accentColor: cssVar('accent'),
                  }}
                />
                <span
                  onDoubleClick={() => setFullness(1.0)}
                  title="Double-click to reset to 1.00"
                  style={{
                    fontSize: 11,
                    fontVariantNumeric: 'tabular-nums',
                    color: cssVar('text'),
                    minWidth: 28,
                    textAlign: 'right',
                    cursor: 'pointer',
                    userSelect: 'none',
                  }}
                >
                  {fullness.toFixed(2)}
                </span>
              </div>
            </HudField>
          )}

          <HudField label="Corner" hideLabelInHorizontal>
            <HudSegmented ariaLabel="Fillet corner flavor">
              {(
                [
                  ['patch', 'Patch'],
                  ['mitre', 'Mitre'],
                  ['setback', 'Setback'],
                ] as const
              ).map(([id, label]) => {
                const disabled =
                  (id === 'mitre' && !canMitre) ||
                  (id === 'setback' && (filletType === 'variable' || !canSetback));
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={cornerFlavor === id}
                    title={
                      id === 'patch'
                        ? 'Standard ball corner patch'
                        : id === 'mitre'
                          ? canMitre
                            ? 'Machined mitre seams (3 convex or 3 concave edges meeting at a corner)'
                            : 'Select all 3 edges meeting at a corner to use Mitre'
                          : filletType === 'variable'
                            ? 'Variable radius does not support Setback'
                            : canSetback
                              ? 'Softer molded setback corner (3+ edges meeting at a corner)'
                              : 'Select all 3+ edges meeting at a corner to use Setback'
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setCornerFlavor(id)}
                    style={{
                      ...adaptiveModeBtnStyle('solid', cornerFlavor === id, layout),
                      opacity: disabled ? 0.38 : 1,
                      cursor: disabled ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </HudSegmented>
          </HudField>

          {filletType === 'constant' && wallInfo.pairCount > 0 && (
            <>
              <HudField label="Wall" hideLabelInHorizontal>
                <HudSegmented ariaLabel="Uniform wall thickness fillet">
                  {concentricWall && (
                    <button
                      type="button"
                      title={
                        concentricWallRef === 'outer'
                          ? 'Radius controls Outer corner — click to swap so Radius controls Inner corner'
                          : 'Radius controls Inner corner — click to swap so Radius controls Outer corner'
                      }
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => swapConcentricWallRef()}
                      style={adaptiveModeBtnStyle('solid', false, layout)}
                    >
                      {concentricWallRef === 'outer' ? 'Outer ⇄' : 'Inner ⇄'}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-pressed={concentricWall}
                    title="Keep uniform wall thickness (R_out − R_in = wall thickness) across paired outer/inner corners for clean 3D printing"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setConcentricWall(!concentricWall)}
                    style={adaptiveModeBtnStyle('solid', concentricWall, layout)}
                  >
                    Uniform
                  </button>
                </HudSegmented>
              </HudField>
              {concentricWall && layout === 'vertical' && (
                <div
                  style={{
                    fontSize: 10.5,
                    color: cssVar('text-muted'),
                    marginTop: -4,
                    textAlign: 'right',
                    lineHeight: 1.35,
                  }}
                >
                  {wallInfo.wallThicknessMm !== null && baseRadiusMm > 0 ? (
                    concentricWallRef === 'outer' ? (
                      baseRadiusMm - wallInfo.wallThicknessMm >= 0.05 ? (
                        <>
                          Out {formatLength(baseRadiusMm, displayUnit)} · In{' '}
                          {formatLength(baseRadiusMm - wallInfo.wallThicknessMm, displayUnit)}
                        </>
                      ) : (
                        <>Out {formatLength(baseRadiusMm, displayUnit)} · In sharp</>
                      )
                    ) : (
                      <>
                        Out {formatLength(baseRadiusMm + wallInfo.wallThicknessMm, displayUnit)} · In{' '}
                        {formatLength(baseRadiusMm, displayUnit)}
                      </>
                    )
                  ) : wallInfo.wallThicknessMm !== null ? (
                    <>Wall {formatLength(wallInfo.wallThicknessMm, displayUnit)} ({wallInfo.pairCount} {wallInfo.pairCount === 1 ? 'pair' : 'pairs'})</>
                  ) : (
                    <>{wallInfo.pairCount} wall pairs ({formatLength(wallInfo.minWallThicknessMm ?? 0, displayUnit)}–{formatLength(wallInfo.maxWallThicknessMm ?? 0, displayUnit)})</>
                  )}
                </div>
              )}
            </>
          )}

          <HudField label="Chain" hideLabelInHorizontal>
            <label
              title="Automatically follow smooth tangent-connected edges when clicking an edge"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                height: 24,
                padding: '0 6px',
                borderRadius: 5,
                cursor: 'pointer',
                fontSize: 11.5,
                color: cssVar('text'),
                userSelect: 'none',
                whiteSpace: 'nowrap',
              }}
            >
              <input
                type="checkbox"
                checked={tangentChain}
                onChange={(e) => setTangentChain(e.target.checked)}
                style={{ margin: 0, cursor: 'pointer', accentColor: cssVar('accent') }}
              />
              <span>Tangent Chain</span>
            </label>
          </HudField>
        </>
      )}

      {edgesCount === 0 && vertices.length === 1 && (
        <VertexSetbacksHud
          vertex={vertices[0]!}
          baseValueMm={baseRadiusMm}
          snapEnabled={snapEnabled}
          onToggleSnap={toggleVertexSnap}
          onChangeDistances={(dists) => setVertexEdgeDistances(0, dists)}
        />
      )}

      <HudActions>
        <button type="submit" style={commitBtn} title="Apply fillet (Enter)">
          Apply
        </button>
      </HudActions>
    </>
  );
}

const unitStyle: React.CSSProperties = hudUnitStyle;

const angleStepperWrapStyle: React.CSSProperties = {
  display: 'inline-flex',
  flexDirection: 'column',
  marginLeft: 2,
  lineHeight: 1,
};

const angleStepperBtnStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 7,
  lineHeight: '8px',
  padding: '1px 3px',
  cursor: 'pointer',
};

const commitBtn: React.CSSProperties = hudCommitBtnStyle('solid');
