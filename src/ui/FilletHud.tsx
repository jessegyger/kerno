import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import { useFilletStore } from '../solid/filletSession';
import type { VertexTargetRef } from '../solid/fillet';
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
  const edges = useFilletStore((s) => s.edges);
  const vertices = useFilletStore((s) => s.vertices);
  const error = useFilletStore((s) => s.error);
  const limitWarning = useFilletStore((s) => s.limitWarning);
  const maxRadiusMm = useFilletStore((s) => s.maxRadiusMm);
  const atMaxLimit = useFilletStore((s) => s.atMaxLimit);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const setRadius = useFilletStore((s) => s.setRadius);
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
      verticalWidth={isVertexMode ? 248 : undefined}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel fillet"
      error={shownError}
    >
      <FilletHudBody
        edgesCount={edges.length}
        vertices={vertices}
        radius={radius}
        maxRadiusMm={maxRadiusMm}
        atMaxLimit={atMaxLimit}
        radiusHot={radiusHot}
        radiusRef={radiusRef}
        snapEnabled={vertexSnapEnabled}
        setRadiusHot={setRadiusHot}
        setRadius={setRadius}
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
  maxRadiusMm,
  atMaxLimit,
  radiusHot,
  radiusRef,
  snapEnabled,
  setRadiusHot,
  setRadius,
  setVertexEdgeDistances,
  toggleVertexSnap,
}: {
  edgesCount: number;
  vertices: VertexTargetRef[];
  radius: string;
  maxRadiusMm: number | null;
  atMaxLimit: boolean;
  radiusHot: boolean;
  radiusRef: React.RefObject<HTMLInputElement | null>;
  snapEnabled: boolean;
  setRadiusHot: (hot: boolean) => void;
  setRadius: (value: string, source: 'type' | 'drag') => void;
  setVertexEdgeDistances: (index: number, distances: number[] | undefined) => void;
  toggleVertexSnap: () => void;
}) {
  const layout = useHudLayout();
  const displayUnit = useDisplayLengthUnit();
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

      <HudField label="Radius" hideLabelInHorizontal>
        <label style={adaptiveFieldBoxStyle('solid', radiusHot, layout)}>
          <VariableOfferInput
            ref={radiusRef}
            value={radius.replace(/mm$/i, '')}
            placeholder="0"
            aria-label="Fillet radius"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            onFocus={() => setRadiusHot(true)}
            onBlur={() => setRadiusHot(false)}
            onChange={(event) => setRadius(event.target.value, 'type')}
            style={adaptiveInputStyle(layout, 52, radius.replace(/mm$/i, ''))}
          />
          <span style={unitStyle}>{displayUnit} R</span>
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
