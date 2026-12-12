import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSectionAnalysisStore } from '../solid/sectionAnalysisSession';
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
  useHudLayout,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudCommitBtnStyle, hudModeBtnStyle, hudUnitStyle } from './hudStyles';
import { cssVar } from './theme';
import { LengthUnitLabel } from './UnitLabel';

export function SectionAnalysisHud() {
  const active = useSectionAnalysisStore((s) => s.active);
  const editingId = useSectionAnalysisStore((s) => s.editingId);
  const origin = useSectionAnalysisStore((s) => s.origin);
  const normal = useSectionAnalysisStore((s) => s.normal);
  const offset = useSectionAnalysisStore((s) => s.offset);
  const offsetTyped = useSectionAnalysisStore((s) => s.offsetTyped);
  const flipped = useSectionAnalysisStore((s) => s.flipped);
  const error = useSectionAnalysisStore((s) => s.error);
  const setWorldPlane = useSectionAnalysisStore((s) => s.setWorldPlane);
  const setOffset = useSectionAnalysisStore((s) => s.setOffset);
  const flip = useSectionAnalysisStore((s) => s.flip);
  const commit = useSectionAnalysisStore((s) => s.commit);
  const close = useSectionAnalysisStore((s) => s.close);

  const offsetRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState(false);

  const hasPlane = Boolean(origin && normal);

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('section-offset', () => offsetRef.current);
  }, [active]);

  useLayoutEffect(() => {
    if (!active || !hasPlane || offsetTyped) return;
    autoFocusSelect(offsetRef.current);
  }, [active, hasPlane, offset, offsetTyped]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="analysis"
      toolId="sectionAnalysis"
      title={editingId ? 'Edit Section' : 'Section Analysis'}
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel section analysis"
      error={error}
    >
      <SectionAnalysisHudBody
        editingId={editingId}
        hasPlane={hasPlane}
        offset={offset}
        flipped={flipped}
        hot={hot}
        offsetRef={offsetRef}
        setHot={setHot}
        setWorldPlane={setWorldPlane}
        setOffset={setOffset}
        flip={flip}
      />
    </ToolHudShell>
  );
}

function SectionAnalysisHudBody({
  editingId,
  hasPlane,
  offset,
  flipped,
  hot,
  offsetRef,
  setHot,
  setWorldPlane,
  setOffset,
  flip,
}: {
  editingId: string | null;
  hasPlane: boolean;
  offset: string;
  flipped: boolean;
  hot: boolean;
  offsetRef: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: boolean) => void;
  setWorldPlane: (plane: 'xy' | 'xz' | 'yz') => void;
  setOffset: (value: string, source: 'type' | 'drag') => void;
  flip: () => void;
}) {
  const layout = useHudLayout();
  return (
    <>
      <HudStatusPill filled={hasPlane}>
        <span
          style={{
            padding: layout === 'vertical' ? 0 : '0 6px',
            fontSize: 12,
            color: hasPlane ? cssVar('text') : cssVar('text-muted'),
          }}
        >
          {hasPlane ? 'Plane active (click face to change)' : 'Click a planar face or origin plane'}
        </span>
      </HudStatusPill>

      <HudSegmented ariaLabel="Reference plane">
        {(['xy', 'xz', 'yz'] as const).map((planeId) => (
          <button
            key={planeId}
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setWorldPlane(planeId)}
            style={{
              ...planeBtn,
              ...(layout === 'vertical' ? { flex: '1 0 auto' } : null),
            }}
            title={`Use ${planeId.toUpperCase()} origin plane`}
          >
            {planeId.toUpperCase()}
          </button>
        ))}
      </HudSegmented>

      {hasPlane && (
        <HudField label="Offset" hideLabelInHorizontal>
          <HudPair>
            <label style={adaptiveFieldBoxStyle('analysis', hot, layout)}>
              <VariableOfferInput
                ref={offsetRef}
                value={offset.replace(/mm$/i, '')}
                placeholder="0"
                aria-label="Section plane offset in millimeters"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                onFocus={() => setHot(true)}
                onBlur={() => setHot(false)}
                onChange={(event) => setOffset(event.target.value, 'type')}
                style={adaptiveInputStyle(layout, 58, offset.replace(/mm$/i, ''))}
              />
              <LengthUnitLabel style={unitStyle} />
            </label>

            <button
              type="button"
              aria-pressed={flipped}
              onMouseDown={(event) => event.preventDefault()}
              onClick={flip}
              style={modeBtn(flipped)}
              title="Flip which side of the cut is hidden"
            >
              Flip
            </button>
          </HudPair>
        </HudField>
      )}

      <HudActions>
        <button
          type="submit"
          disabled={!hasPlane}
          style={commitBtn(!hasPlane)}
          title="Add section analysis (Enter)"
        >
          {editingId ? 'Save' : 'Apply'}
        </button>
      </HudActions>
    </>
  );
}

const planeBtn: React.CSSProperties = {
  height: 28,
  padding: '0 7px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  color: cssVar('text-faint'),
  fontSize: 11,
  fontWeight: 600,
  cursor: 'pointer',
};

function modeBtn(active: boolean): React.CSSProperties {
  return hudModeBtnStyle('analysis', active);
}

const unitStyle: React.CSSProperties = hudUnitStyle;

function commitBtn(disabled: boolean): React.CSSProperties {
  return hudCommitBtnStyle('analysis', disabled);
}
