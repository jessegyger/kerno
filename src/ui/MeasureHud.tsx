import React, { useEffect } from 'react';
import { useMeasureStore } from '../measure/measureSession';
import { useDisplayLengthUnit } from './UnitLabel';
import {
  HudActions,
  HudSection,
  HudStatusPill,
  ToolHudShell,
  useHudLayout,
} from './ToolHudShell';
import { hudCancelBtnStyle } from './hudStyles';
import { cssVar } from './theme';

type MeasureHudResult = ReturnType<typeof useMeasureStore.getState>['result'];

export function MeasureHud() {
  const active = useMeasureStore((s) => s.active);
  const selections = useMeasureStore((s) => s.selections);
  const result = useMeasureStore((s) => s.result);
  const copiedHint = useMeasureStore((s) => s.copiedHint);
  const removeSelection = useMeasureStore((s) => s.removeSelection);
  const clearSelections = useMeasureStore((s) => s.clearSelections);
  const refreshResult = useMeasureStore((s) => s.refreshResult);
  const copyValue = useMeasureStore((s) => s.copyValue);
  const close = useMeasureStore((s) => s.close);
  const displayUnit = useDisplayLengthUnit();

  useEffect(() => {
    if (active) refreshResult();
  }, [active, displayUnit, refreshResult]);

  if (!active) return null;

  return (
    <ToolHudShell
      as="div"
      category="analysis"
      toolId="measure"
      title="Measure"
      dataTestId="measure-hud"
      onClose={close}
      closeLabel="Close Measure"
    >
      <MeasureHudBody
        selections={selections}
        result={result}
        copiedHint={copiedHint}
        removeSelection={removeSelection}
        clearSelections={clearSelections}
        copyValue={copyValue}
      />
    </ToolHudShell>
  );
}

function MeasureHudBody({
  selections,
  result,
  copiedHint,
  removeSelection,
  clearSelections,
  copyValue,
}: {
  selections: { label: string }[];
  result: MeasureHudResult;
  copiedHint: string | null;
  removeSelection: (index: 0 | 1) => void;
  clearSelections: () => void;
  copyValue: (value: string, label: string) => void;
}) {
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const sel1 = selections[0] ?? null;
  const sel2 = selections[1] ?? null;

  return (
    <>
      <HudStatusPill active={!sel1} filled={Boolean(sel1)}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: isVertical ? 0 : '0 7px',
            fontSize: 12,
            color: sel1 ? cssVar('text') : cssVar('text-muted'),
            minWidth: 0,
          }}
        >
          {sel1 ? (
            <>
              <span
                aria-hidden="true"
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: '#38bdf8',
                  flex: 'none',
                }}
              />
              <span>{sel1.label}</span>
              <button
                type="button"
                aria-label="Remove first selection"
                onClick={() => removeSelection(0)}
                style={slotRemoveBtn}
              >
                ×
              </button>
            </>
          ) : (
            'Click face, edge, line, circle, arc, or point'
          )}
        </span>
      </HudStatusPill>

      {sel1 ? (
        <HudStatusPill active={!sel2} filled={Boolean(sel2)}>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: isVertical ? 0 : '0 7px',
              fontSize: 12,
              color: sel2 ? cssVar('text') : cssVar('text-muted'),
              minWidth: 0,
            }}
          >
            {sel2 ? (
              <>
                <span
                  aria-hidden="true"
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: '#2dd4bf',
                    flex: 'none',
                  }}
                />
                <span>{sel2.label}</span>
                <button
                  type="button"
                  aria-label="Remove second selection"
                  onClick={() => removeSelection(1)}
                  style={slotRemoveBtn}
                >
                  ×
                </button>
              </>
            ) : (
              'Click 2nd entity to compare…'
            )}
          </span>
        </HudStatusPill>
      ) : null}

      {result ? (
        <HudSection divided horizontalFullRow>
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: cssVar('text-muted'),
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              marginRight: 2,
            }}
          >
            {result.summaryTitle}
          </span>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 5,
            }}
          >
            {result.metrics.map((m) => (
              <button
                key={m.label}
                type="button"
                onClick={() => copyValue(m.copyValue, m.label)}
                title={`Click to copy ${m.label}`}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  height: 24,
                  padding: '0 8px',
                  borderRadius: 6,
                  border: `1px solid ${m.accent ? cssVar('palette-analysis') : cssVar('border')}`,
                  background: m.accent
                    ? `color-mix(in srgb, ${cssVar('palette-analysis')} 16%, transparent)`
                    : cssVar('section-bg'),
                  color: cssVar('text'),
                  fontSize: 12,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                <span style={{ color: cssVar('text-muted'), fontSize: 11 }}>{m.label}</span>
                <span
                  style={{
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                    fontWeight: m.accent ? 700 : 600,
                    color: m.accent ? cssVar('palette-analysis') : cssVar('text'),
                  }}
                >
                  {m.value}
                </span>
              </button>
            ))}
          </div>

          {copiedHint ? (
            <span
              role="status"
              style={{
                fontSize: 11,
                fontWeight: 600,
                color: cssVar('palette-analysis'),
                marginLeft: isVertical ? 0 : 4,
              }}
            >
              {copiedHint}
            </span>
          ) : null}
        </HudSection>
      ) : null}

      {selections.length > 0 ? (
        <HudActions>
          <button
            type="button"
            onClick={clearSelections}
            style={hudCancelBtnStyle}
            title="Clear selections"
          >
            Clear
          </button>
        </HudActions>
      ) : null}
    </>
  );
}

const slotRemoveBtn: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 14,
  lineHeight: 1,
  padding: '0 2px',
  cursor: 'pointer',
};
