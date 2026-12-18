import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useChamferStore } from '../solid/chamferSession';
import type { VertexTargetRef } from '../solid/fillet';
import { switchChamferToFillet } from '../solid/filletChamferSwitch';
import { VertexSetbacksHud } from './VertexSetbacksHud';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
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
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';
import { useToolDockStore } from './toolDockStore';

export function ChamferHud() {
  const active = useChamferStore((s) => s.active);
  const mode = useChamferStore((s) => s.mode);
  const distance1 = useChamferStore((s) => s.distance1);
  const distance2 = useChamferStore((s) => s.distance2);
  const d1Typed = useChamferStore((s) => s.d1Typed);
  const edges = useChamferStore((s) => s.edges);
  const vertices = useChamferStore((s) => s.vertices);
  const error = useChamferStore((s) => s.error);
  const setMode = useChamferStore((s) => s.setMode);
  const setDistance1 = useChamferStore((s) => s.setDistance1);
  const setDistance2 = useChamferStore((s) => s.setDistance2);
  const swapDistances = useChamferStore((s) => s.swapDistances);
  const clearEdges = useChamferStore((s) => s.clearEdges);
  const clearVertices = useChamferStore((s) => s.clearVertices);
  const setVertexEdgeDistances = useChamferStore((s) => s.setVertexEdgeDistances);
  const vertexSnapEnabled = useChamferStore((s) => s.vertexSnapEnabled);
  const toggleVertexSnap = useChamferStore((s) => s.toggleVertexSnap);
  const commit = useChamferStore((s) => s.commit);
  const close = useChamferStore((s) => s.close);
  const isVertexMode = vertices.length > 0 && edges.length === 0;

  const d1Ref = useRef<HTMLInputElement>(null);
  const d2Ref = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState<'d1' | 'd2' | null>(null);

  useEffect(() => {
    if (!active) return;
    useToolDockStore.getState().clearToolSize('chamfer3d');
    const u1 = bindDraggedInput('chamfer-d1', () => d1Ref.current);
    const u2 = bindDraggedInput('chamfer-d2', () => d2Ref.current);
    return () => {
      u1();
      u2();
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active || d1Typed) return;
    autoFocusSelect(d1Ref.current);
  }, [active, distance1, d1Typed]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="chamfer3d"
      title={isVertexMode ? 'Chamfer Vertex' : 'Chamfer'}
      verticalWidth={isVertexMode ? 248 : undefined}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel chamfer"
      error={error}
    >
      <ChamferHudBody
        mode={mode}
        distance1={distance1}
        distance2={distance2}
        edgesCount={edges.length}
        vertices={vertices}
        hot={hot}
        d1Ref={d1Ref}
        d2Ref={d2Ref}
        snapEnabled={vertexSnapEnabled}
        setHot={setHot}
        setMode={setMode}
        setDistance1={setDistance1}
        setDistance2={setDistance2}
        swapDistances={swapDistances}
        setVertexEdgeDistances={setVertexEdgeDistances}
        toggleVertexSnap={toggleVertexSnap}
        clearSelection={() => {
          clearEdges();
          clearVertices();
        }}
      />
    </ToolHudShell>
  );
}

function ChamferHudBody({
  mode,
  distance1,
  distance2,
  edgesCount,
  vertices,
  hot,
  d1Ref,
  d2Ref,
  snapEnabled,
  setHot,
  setMode,
  setDistance1,
  setDistance2,
  swapDistances,
  setVertexEdgeDistances,
  toggleVertexSnap,
  clearSelection,
}: {
  mode: 'equal' | 'twoDistance';
  distance1: string;
  distance2: string;
  edgesCount: number;
  vertices: VertexTargetRef[];
  hot: 'd1' | 'd2' | null;
  d1Ref: React.RefObject<HTMLInputElement | null>;
  d2Ref: React.RefObject<HTMLInputElement | null>;
  snapEnabled: boolean;
  setHot: (hot: 'd1' | 'd2' | null) => void;
  setMode: (mode: 'equal' | 'twoDistance') => void;
  setDistance1: (v: string, source: 'type' | 'drag') => void;
  setDistance2: (v: string, source: 'type' | 'drag') => void;
  swapDistances: () => void;
  setVertexEdgeDistances: (index: number, distances: number[] | undefined) => void;
  toggleVertexSnap: () => void;
  clearSelection: () => void;
}) {
  const layout = useHudLayout();
  const tangentChain = useChamferStore((s) => s.tangentChain);
  const setTangentChain = useChamferStore((s) => s.setTangentChain);
  const verticesCount = vertices.length;
  const parsedD1 = Number.parseFloat(distance1.replace(/mm$/i, '').trim());
  const baseD1Mm = Number.isFinite(parsedD1) && parsedD1 > 0 ? parsedD1 : 0;
  const totalSelected = edgesCount + verticesCount;
  const vertexOnly = verticesCount > 0 && edgesCount === 0;
  const effectiveMode = vertexOnly ? 'equal' : mode;
  const selectionLabel =
    totalSelected === 0
      ? 'Click edges or corners to select'
      : edgesCount > 0 && verticesCount > 0
        ? `${edgesCount} edge${edgesCount === 1 ? '' : 's'}, ${verticesCount} corner${verticesCount === 1 ? '' : 's'}`
        : verticesCount > 0
          ? `${verticesCount} corner${verticesCount === 1 ? '' : 's'} selected`
          : `${edgesCount} edge${edgesCount === 1 ? '' : 's'} selected`;

  const swapButton = (
    <button
      type="button"
      aria-label="Swap distances"
      title="Swap all D1 and D2 distances"
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.currentTarget.blur();
        swapDistances();
      }}
      style={swapBtn}
    >
      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M2.5 5.2h10.2M10 2.5l2.8 2.7L10 7.9M13.5 10.8H3.3M6 8.1 3.2 10.8 6 13.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );

  return (
    <>
      <HudSegmented ariaLabel="Edge operation">
        <button
          type="button"
          aria-pressed={false}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => switchChamferToFillet()}
          style={adaptiveModeBtnStyle('solid', false, layout)}
        >
          Fillet
        </button>
        <button
          type="button"
          aria-pressed={true}
          onMouseDown={(event) => event.preventDefault()}
          style={adaptiveModeBtnStyle('solid', true, layout)}
        >
          Chamfer
        </button>
      </HudSegmented>

      <HudStatusPill filled={totalSelected > 0}>
        <span
          style={{
            padding: layout === 'vertical' ? 0 : '0 6px',
            fontSize: 12,
            color: totalSelected > 0 ? cssVar('text') : cssVar('text-muted'),
          }}
        >
          {selectionLabel}
        </span>
        {totalSelected > 0 ? (
          <button
            type="button"
            aria-label="Clear selection"
            title="Clear selection"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              clearSelection();
            }}
            style={clearBtn}
          >
            ×
          </button>
        ) : null}
      </HudStatusPill>

      {!vertexOnly && (
        <HudSegmented ariaLabel="Chamfer mode">
          <button
            type="button"
            aria-pressed={mode === 'equal'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setMode('equal')}
            style={adaptiveModeBtnStyle('solid', mode === 'equal', layout)}
          >
            Equal
          </button>
          <button
            type="button"
            aria-pressed={mode === 'twoDistance'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setMode('twoDistance')}
            style={adaptiveModeBtnStyle('solid', mode === 'twoDistance', layout)}
          >
            Two Distances
          </button>
        </HudSegmented>
      )}

      <HudField label={effectiveMode === 'equal' ? 'Distance' : 'Dist 1'} hideLabelInHorizontal>
        <HudPair>
          <label style={adaptiveFieldBoxStyle('solid', hot === 'd1', layout)}>
            <VariableOfferInput
              ref={d1Ref}
              value={distance1.replace(/mm$/i, '')}
              placeholder="0"
              aria-label={effectiveMode === 'equal' ? 'Chamfer distance in millimeters' : 'Chamfer distance 1 in millimeters'}
              inputMode="decimal"
              autoComplete="off"
              spellCheck={false}
              onFocus={() => setHot('d1')}
              onBlur={() => setHot(null)}
              onChange={(event) => setDistance1(event.target.value, 'type')}
              style={adaptiveInputStyle(layout, 52, distance1.replace(/mm$/i, ''))}
            />
            <LengthUnitLabel style={unitStyle} />
          </label>
          {effectiveMode === 'twoDistance' ? swapButton : null}
        </HudPair>
      </HudField>

      {effectiveMode === 'twoDistance' ? (
        <HudField label="Dist 2" hideLabelInHorizontal>
          <HudPair>
            <label style={adaptiveFieldBoxStyle('solid', hot === 'd2', layout)}>
              <VariableOfferInput
                ref={d2Ref}
                value={distance2.replace(/mm$/i, '')}
                placeholder="0"
                aria-label="Chamfer distance 2 in millimeters"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot('d2')}
                onBlur={() => setHot(null)}
                onChange={(event) => setDistance2(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 52, distance2.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={unitStyle} />
            </label>
            {layout === 'vertical' ? (
              <span aria-hidden="true" style={swapSpacer} />
            ) : null}
          </HudPair>
        </HudField>
      ) : null}

      {!(edgesCount === 0 && vertices.length > 0) && (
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
      )}

      {edgesCount === 0 && vertices.length === 1 && (
        <VertexSetbacksHud
          vertex={vertices[0]!}
          baseValueMm={baseD1Mm}
          snapEnabled={snapEnabled}
          onToggleSnap={toggleVertexSnap}
          onChangeDistances={(dists) => setVertexEdgeDistances(0, dists)}
        />
      )}

      <HudActions>
        <button type="submit" style={commitBtn} title="Apply chamfer (Enter)">
          Apply
        </button>
      </HudActions>
    </>
  );
}

const clearBtn: React.CSSProperties = {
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
};

const swapBtn: React.CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  color: cssVar('text'),
  cursor: 'pointer',
  outline: 'none',
};

const swapSpacer: React.CSSProperties = {
  width: 28,
  height: 28,
  flexShrink: 0,
};

const unitStyle: React.CSSProperties = hudUnitStyle;

const commitBtn: React.CSSProperties = hudCommitBtnStyle('solid');
