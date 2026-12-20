import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useShellStore } from '../solid/shellSession';
import { useKernelStore } from '../kernel/client';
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
import { LengthUnitLabel } from './UnitLabel';

/** Shell uses the unified draggable ToolHudShell layout. */
export function ShellHud() {
  const active = useShellStore((s) => s.active);
  const thickness = useShellStore((s) => s.thickness);
  const thicknessTyped = useShellStore((s) => s.thicknessTyped);
  const target = useShellStore((s) => s.target);
  const openings = useShellStore((s) => s.openings);
  const error = useShellStore((s) => s.error);
  const previewError = useKernelStore((s) => (active ? s.previewError : null));
  const setTarget = useShellStore((s) => s.setTarget);
  const setThickness = useShellStore((s) => s.setThickness);
  const clearOpenings = useShellStore((s) => s.clearOpenings);
  const commit = useShellStore((s) => s.commit);
  const close = useShellStore((s) => s.close);

  const thicknessRef = useRef<HTMLInputElement>(null);
  const [hot, setHot] = useState(false);
  const shown = error || previewError;

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('shell-thickness', () => thicknessRef.current);
  }, [active]);

  useLayoutEffect(() => {
    const hasSelection = target !== null || openings.length > 0;
    if (!active || thicknessTyped || !hasSelection) return;
    autoFocusSelect(thicknessRef.current);
  }, [active, thickness, thicknessTyped, target, openings.length]);

  if (!active) return null;

  return (
    <ToolHudShell
      category="solid"
      toolId="shell"
      title="Shell"
      onSubmit={commit}
      onClose={close}
      closeLabel="Cancel shell"
      error={shown}
    >
      <ShellHudBody
        target={target}
        openingsCount={openings.length}
        thickness={thickness}
        hot={hot}
        thicknessRef={thicknessRef}
        setHot={setHot}
        setTarget={setTarget}
        setThickness={setThickness}
        clearOpenings={clearOpenings}
      />
    </ToolHudShell>
  );
}

function ShellHudBody({
  target,
  openingsCount,
  thickness,
  hot,
  thicknessRef,
  setHot,
  setTarget,
  setThickness,
  clearOpenings,
}: {
  target: 'face' | 'body';
  openingsCount: number;
  thickness: string;
  hot: boolean;
  thicknessRef: React.RefObject<HTMLInputElement | null>;
  setHot: (hot: boolean) => void;
  setTarget: (target: 'face' | 'body') => void;
  setThickness: (value: string, source: 'type' | 'drag') => void;
  clearOpenings: () => void;
}) {
  const layout = useHudLayout();
  return (
    <>
      <HudSegmented ariaLabel="Shell target">
        <button
          type="button"
          aria-pressed={target === 'face'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setTarget('face')}
          style={adaptiveModeBtnStyle('solid', target === 'face', layout)}
        >
          Face
        </button>
        <button
          type="button"
          aria-pressed={target === 'body'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setTarget('body')}
          style={adaptiveModeBtnStyle('solid', target === 'body', layout)}
        >
          Body
        </button>
      </HudSegmented>

      <HudStatusPill filled={target === 'body' || openingsCount > 0}>
        <span
          style={{
            padding: layout === 'vertical' ? 0 : '0 6px',
            fontSize: 12,
            color: target === 'body' || openingsCount > 0 ? cssVar('text') : cssVar('text-muted'),
          }}
        >
          {target === 'body'
            ? 'Closed shell'
            : openingsCount === 0
              ? 'Click faces to open'
              : `${openingsCount} open face${openingsCount === 1 ? '' : 's'}`}
        </span>
        {openingsCount > 0 ? (
          <button
            type="button"
            aria-label="No opening"
            title="No opening"
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              clearOpenings();
            }}
            style={clearBtn}
          >
            ×
          </button>
        ) : null}
      </HudStatusPill>

      <HudField label="Thickness" hideLabelInHorizontal>
        <label style={adaptiveFieldBoxStyle('solid', hot, layout)}>
          <VariableOfferInput
            ref={thicknessRef}
            value={thickness.replace(/mm$/i, '')}
            placeholder="2"
            aria-label="Shell thickness in millimeters"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            onFocus={() => setHot(true)}
            onBlur={() => setHot(false)}
            onChange={(event) => setThickness(event.target.value, 'type')}
            style={adaptiveInputStyle(layout, 52, thickness.replace(/mm$/i, ''))}
          />
          <LengthUnitLabel style={hudUnitStyle} />
        </label>
      </HudField>

      <HudActions>
        <button type="submit" style={hudCommitBtnStyle('solid')} title="Apply shell (Enter)">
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
