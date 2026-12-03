import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useKernelStore } from '../kernel/client';
import { useFilletStore } from '../solid/filletSession';
import { autoFocusSelect, bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudField,
  HudStatusPill,
  ToolHudShell,
  adaptiveFieldBoxStyle,
  adaptiveInputStyle,
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { formatLength } from '../core/expressions/units';
import { useDisplayLengthUnit } from './UnitLabel';

export function FilletHud() {
  const active = useFilletStore((s) => s.active);
  if (!active) return null;
  return <FilletHudInner />;
}

function FilletHudInner() {
  const active = useFilletStore((s) => s.active);
  const radius = useFilletStore((s) => s.radius);
  const edges = useFilletStore((s) => s.edges);
  const error = useFilletStore((s) => s.error);
  const limitWarning = useFilletStore((s) => s.limitWarning);
  const maxRadiusMm = useFilletStore((s) => s.maxRadiusMm);
  const atMaxLimit = useFilletStore((s) => s.atMaxLimit);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const setRadius = useFilletStore((s) => s.setRadius);
  const commit = useFilletStore((s) => s.commit);
  const close = useFilletStore((s) => s.close);
  const shownError = error || limitWarning || previewError;

  const radiusRef = useRef<HTMLInputElement>(null);
  const radiusTyped = useFilletStore((s) => s.radiusTyped);
  const [radiusHot, setRadiusHot] = useState(false);

  useEffect(() => {
    if (!active) return;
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
      title="Fillet"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel fillet"
      error={shownError}
    >
      <FilletHudBody
        edgesCount={edges.length}
        radius={radius}
        maxRadiusMm={maxRadiusMm}
        atMaxLimit={atMaxLimit}
        radiusHot={radiusHot}
        radiusRef={radiusRef}
        setRadiusHot={setRadiusHot}
        setRadius={setRadius}
      />
    </ToolHudShell>
  );
}

function FilletHudBody({
  edgesCount,
  radius,
  maxRadiusMm,
  atMaxLimit,
  radiusHot,
  radiusRef,
  setRadiusHot,
  setRadius,
}: {
  edgesCount: number;
  radius: string;
  maxRadiusMm: number | null;
  atMaxLimit: boolean;
  radiusHot: boolean;
  radiusRef: React.RefObject<HTMLInputElement | null>;
  setRadiusHot: (hot: boolean) => void;
  setRadius: (value: string, source: 'type' | 'drag') => void;
}) {
  const layout = useHudLayout();
  const displayUnit = useDisplayLengthUnit();
  return (
    <>
      <HudStatusPill filled={edgesCount > 0} active={edgesCount === 0}>
        <span
          style={{
            fontSize: 12,
            color: edgesCount > 0 ? cssVar('text') : cssVar('text-muted'),
            padding: layout === 'vertical' ? 0 : '0 6px',
          }}
        >
          {edgesCount === 0
            ? 'Click edges to select'
            : atMaxLimit && maxRadiusMm && maxRadiusMm > 0
              ? `Max ${formatLength(maxRadiusMm, displayUnit)}`
              : `${edgesCount} edge${edgesCount === 1 ? '' : 's'} selected`}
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
        </label>
      </HudField>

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
