import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import { useFilletStore } from '../solid/filletSession';
import type {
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
  const edges = useFilletStore((s) => s.edges);
  const vertices = useFilletStore((s) => s.vertices);
  const error = useFilletStore((s) => s.error);
  const limitWarning = useFilletStore((s) => s.limitWarning);
  const maxRadiusMm = useFilletStore((s) => s.maxRadiusMm);
  const atMaxLimit = useFilletStore((s) => s.atMaxLimit);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const setRadius = useFilletStore((s) => s.setRadius);
  const setFilletType = useFilletStore((s) => s.setFilletType);
  const setRadiusEnd = useFilletStore((s) => s.setRadiusEnd);
  const setContinuity = useFilletStore((s) => s.setContinuity);
  const setCornerFlavor = useFilletStore((s) => s.setCornerFlavor);
  const setVertexEdgeDistances = useFilletStore((s) => s.setVertexEdgeDistances);
  const vertexSnapEnabled = useFilletStore((s) => s.vertexSnapEnabled);
  const toggleVertexSnap = useFilletStore((s) => s.toggleVertexSnap);
  const commit = useFilletStore((s) => s.commit);
  const close = useFilletStore((s) => s.close);
  const shownError = error || limitWarning || previewError;
  const isVertexMode = vertices.length > 0 && edges.length === 0;

  const radiusRef = useRef<HTMLInputElement>(null);
  const radiusTyped = useFilletStore((s) => s.radiusTyped);
  const [radiusHot, setRadiusHot] = useState(false);

  useEffect(() => {
    if (!active) return;
    useToolDockStore.getState().clearToolSize('fillet');
    return bindDraggedInput('fillet-radius', () => radiusRef.current);
  }, [active]);

  useLayoutEffect(() => {
    if (!active || radiusTyped) return;
    autoFocusSelect(radiusRef.current);
  }, [active, radius, radiusTyped]);

  return (
    <ToolHudShell
      category="solid"
      toolId="fillet"
      title={isVertexMode ? 'Fillet Vertex' : 'Fillet'}
      verticalWidth={248}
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
        maxRadiusMm={maxRadiusMm}
        atMaxLimit={atMaxLimit}
        radiusHot={radiusHot}
        radiusRef={radiusRef}
        snapEnabled={vertexSnapEnabled}
        setRadiusHot={setRadiusHot}
        setRadius={setRadius}
        setFilletType={setFilletType}
        setRadiusEnd={setRadiusEnd}
        setContinuity={setContinuity}
        setCornerFlavor={setCornerFlavor}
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
  maxRadiusMm,
  atMaxLimit,
  radiusHot,
  radiusRef,
  snapEnabled,
  setRadiusHot,
  setRadius,
  setFilletType,
  setRadiusEnd,
  setContinuity,
  setCornerFlavor,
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
  maxRadiusMm: number | null;
  atMaxLimit: boolean;
  radiusHot: boolean;
  radiusRef: React.RefObject<HTMLInputElement | null>;
  snapEnabled: boolean;
  setRadiusHot: (hot: boolean) => void;
  setRadius: (value: string, source: 'type' | 'drag') => void;
  setFilletType: (filletType: FilletType) => void;
  setRadiusEnd: (value: string) => void;
  setContinuity: (continuity: FilletContinuity) => void;
  setCornerFlavor: (cornerFlavor: FilletCornerFlavor) => void;
  setVertexEdgeDistances: (index: number, distances: number[] | undefined) => void;
  toggleVertexSnap: () => void;
}) {
  const layout = useHudLayout();
  const displayUnit = useDisplayLengthUnit();
  const [radiusEndHot, setRadiusEndHot] = useState(false);
  const isVertexMode = vertices.length > 0 && edgesCount === 0;
  const verticesCount = vertices.length;
  const parsedRadius = Number.parseFloat(radius.replace(/mm$/i, '').trim());
  const baseRadiusMm = Number.isFinite(parsedRadius) && parsedRadius > 0 ? parsedRadius : 0;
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
      </HudStatusPill>

      {!isVertexMode && (
        <HudField label="Type" hideLabelInHorizontal>
          <HudSegmented ariaLabel="Fillet radius type">
            {(
              [
                ['constant', 'Constant'],
                ['chordLength', 'Chord'],
                ['variable', 'Variable'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filletType === id}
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
              value={radiusEnd.replace(/mm$/i, '')}
              placeholder="2"
              aria-label="Fillet end radius"
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setRadiusEndHot(true)}
              onBlur={() => setRadiusEndHot(false)}
              onChange={(event) => setRadiusEnd(event.target.value)}
              style={adaptiveInputStyle(layout, 52, radiusEnd.replace(/mm$/i, ''))}
            />
            <span style={unitStyle}>{displayUnit} R2</span>
          </label>
        </HudField>
      )}

      {!isVertexMode && (
        <>
          <HudField label="Profile" hideLabelInHorizontal>
            <HudSegmented ariaLabel="Fillet profile flavor">
              {(
                [
                  ['circular', 'Circular'],
                  ['G2', 'G2'],
                  ['G3', 'G3'],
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
                          ? 'Rolling-ball circular arc'
                          : `${id} curvature-continuous blend`
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setContinuity(id)}
                    style={{
                      ...adaptiveModeBtnStyle('solid', continuity === id, layout),
                      opacity: disabled ? 0.4 : 1,
                      cursor: disabled ? 'default' : 'pointer',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </HudSegmented>
          </HudField>

          <HudField label="Corner" hideLabelInHorizontal>
            <HudSegmented ariaLabel="Fillet corner flavor">
              {(
                [
                  ['patch', 'Patch'],
                  ['mitre', 'Mitre'],
                  ['setback', 'Setback'],
                ] as const
              ).map(([id, label]) => {
                const disabled = filletType === 'variable' && id === 'setback';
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
                          ? 'Machined mitre lines (3+ convex edges)'
                          : 'Softer molded setback corner (3+ edges)'
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => setCornerFlavor(id)}
                    style={{
                      ...adaptiveModeBtnStyle('solid', cornerFlavor === id, layout),
                      opacity: disabled ? 0.4 : 1,
                      cursor: disabled ? 'default' : 'pointer',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </HudSegmented>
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

const commitBtn: React.CSSProperties = hudCommitBtnStyle('solid');
