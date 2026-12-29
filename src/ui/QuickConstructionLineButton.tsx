import { useDocumentStore } from '../core/commands/store';
import { parameterContext } from '../core/expressions/parameters';
import { lineUv, sketchById } from '../sketch/model';
import { type LineMode, useSketchStore } from '../sketch/store';
import { useHudLayout } from './ToolHudShell';
import { cssVar } from './theme';
import { useT } from '../i18n';

function ConstructionLinePlusIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      style={{ display: 'block' }}
    >
      {/* Dashed construction line */}
      <path
        d="M2.6 13.4L13.4 2.6"
        stroke="currentColor"
        strokeWidth={1.55}
        strokeLinecap="round"
        strokeDasharray="2.5 2.4"
      />
      {/* Endpoints */}
      <circle cx="2.6" cy="13.4" r="1.35" fill="currentColor" />
      <circle cx="13.4" cy="2.6" r="1.35" fill="currentColor" />
      {/* Corner + badge */}
      <path
        d="M13.5 10.8V15.8M11 13.3H16"
        stroke="currentColor"
        strokeWidth={1.7}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function QuickConstructionLineButton({
  toolLabel,
  onLaunch,
  title,
}: {
  toolLabel: string;
  onLaunch: () => void;
  title?: string;
}) {
  const t = useT();
  const layout = useHudLayout();
  const size = layout === 'vertical' ? 30 : 26;
  const resolvedTitle =
    title ?? t('hudB.quickLine.tip', { tool: toolLabel });

  return (
    <button
      type="button"
      title={resolvedTitle}
      aria-label={t('hudB.quickLine.aria', { tool: toolLabel })}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onLaunch}
      style={{
        width: size,
        height: size,
        boxSizing: 'border-box',
        padding: 0,
        borderRadius: 6,
        border: `1px solid ${cssVar('border')}`,
        background: cssVar('section-bg'),
        color: cssVar('text-muted'),
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      <ConstructionLinePlusIcon size={layout === 'vertical' ? 16 : 15} />
    </button>
  );
}

/**
 * Launch the Line tool in one-shot Construction mode and hop straight back
 * to the caller via `onComplete(newLineId | null)`.
 */
export function launchQuickConstructionLine(
  label: string,
  onComplete: (lineId: string | null) => void,
  options?: { lineMode?: LineMode },
): void {
  useSketchStore.getState().openQuickConstructionLine({ label, onComplete }, options);
}

/** Resolve a newly drawn sketch line ID into its 2D UV endpoints `[start, end]`. */
export function resolveSketchLineEndpoints(
  sketchId: string | null,
  lineId: string | null,
): { start: [number, number]; end: [number, number] } | null {
  if (!sketchId || !lineId) return null;
  const doc = useDocumentStore.getState().document;
  const sketch = sketchById(doc, sketchId);
  if (!sketch) return null;
  const line = sketch.lines.find((l) => l.id === lineId);
  if (!line) return null;
  const ctx = parameterContext(doc);
  return lineUv(line, ctx);
}
