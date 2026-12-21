import { Compass, RotateCcw } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { usePrintOrientationStore } from '../print/printOrientationSession';
import { HudActions, HudStatusPill, ToolHudShell, useHudLayout } from './ToolHudShell';
import { hudCommitBtnStyle, hudModeBtnStyle } from './hudStyles';
import { cssVar } from './theme';

export function PrintOrientationHud() {
  const active = usePrintOrientationStore((s) => s.active);
  const targetBodyId = usePrintOrientationStore((s) => s.targetBodyId);
  const showOrigin = usePrintOrientationStore((s) => s.showOrigin);
  const setShowOrigin = usePrintOrientationStore((s) => s.setShowOrigin);
  const resetBody = usePrintOrientationStore((s) => s.resetBody);
  const close = usePrintOrientationStore((s) => s.close);
  const bodies = useDocumentStore((s) => s.document.bodies);

  if (!active) return null;

  const targetBody = targetBodyId ? bodies[targetBodyId] : undefined;
  const hasCustomOrientation = Boolean(targetBody?.printOrientation);

  return (
    <ToolHudShell
      category="solid"
      toolId="printOrientation"
      title="Print Orientation"
      onSubmit={close}
      onClose={close}
      closeLabel="Close Print Orientation"
    >
      <PrintOrientationHudBody
        targetBodyId={targetBodyId}
        targetBodyName={targetBody?.name ?? null}
        hasCustomOrientation={hasCustomOrientation}
        showOrigin={showOrigin}
        onToggleOrigin={() => setShowOrigin(!showOrigin)}
        onReset={() => {
          if (targetBodyId) resetBody(targetBodyId);
        }}
        onDone={close}
      />
    </ToolHudShell>
  );
}

function PrintOrientationHudBody({
  targetBodyId,
  targetBodyName,
  hasCustomOrientation,
  showOrigin,
  onToggleOrigin,
  onReset,
  onDone,
}: {
  targetBodyId: string | null;
  targetBodyName: string | null;
  hasCustomOrientation: boolean;
  showOrigin: boolean;
  onToggleOrigin: () => void;
  onReset: () => void;
  onDone: () => void;
}) {
  const layout = useHudLayout();
  const statusText = showOrigin
    ? targetBodyName
      ? `${targetBodyName} · Click a flat face or Origin plane (XY / XZ / YZ)`
      : 'Click a flat face or Origin plane (XY / XZ / YZ)'
    : targetBodyName
      ? hasCustomOrientation
        ? `${targetBodyName} · Custom bottom face (click another face to change)`
        : `${targetBodyName} · World Bottom (-Z) — click a flat face to set`
      : 'Click any flat face to sit on the build plate';

  return (
    <>
      <HudStatusPill filled={hasCustomOrientation}>
        <span
          style={{
            padding: layout === 'vertical' ? 0 : '0 6px',
            fontSize: 12,
            color: hasCustomOrientation ? cssVar('text') : cssVar('text-muted'),
          }}
        >
          {statusText}
        </span>
      </HudStatusPill>

      <HudActions>
        <button
          type="button"
          aria-pressed={showOrigin}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onToggleOrigin}
          style={{
            ...hudModeBtnStyle('solid', showOrigin),
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
          }}
          title="Show Origin planes (XY / XZ / YZ) to orient parts with no flat bottom face"
        >
          <Compass size={12} />
          <span>Origin</span>
        </button>
        {targetBodyId && hasCustomOrientation ? (
          <button
            type="button"
            onClick={onReset}
            style={{
              ...hudModeBtnStyle('solid', false),
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
            title="Reset back to World Bottom (-Z)"
          >
            <RotateCcw size={12} />
            <span>Reset</span>
          </button>
        ) : null}
        <button type="button" onClick={onDone} style={hudCommitBtnStyle('solid')}>
          Done
        </button>
      </HudActions>
    </>
  );
}
