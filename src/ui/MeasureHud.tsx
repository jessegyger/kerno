import React, { useEffect } from 'react';
import { useMeasureStore } from '../measure/measureSession';
import { useDisplayLengthUnit } from './UnitLabel';
import {
  HudActions,
  HudSection,
  HudStatusPill,
  HudStepBadge,
  HudSteps,
  ToolHudShell,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
} from './ToolHudShell';
import { hudCancelBtnStyle } from './hudStyles';
import { cssVar } from './theme';
import { useT } from '../i18n';

type MeasureHudResult = ReturnType<typeof useMeasureStore.getState>['result'];

export function MeasureHud() {
  const t = useT();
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
      title={t('hudB.measure.title')}
      dataTestId="measure-hud"
      hideNumpad
      verticalWidth={304}
      onReset={selections.length > 0 ? clearSelections : undefined}
      onClose={close}
      closeLabel={t('hudB.measure.close')}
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
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const sel1 = selections[0] ?? null;
  const sel2 = selections[1] ?? null;
  const step1Active = !sel1;
  const step2Active = Boolean(sel1) && !sel2;

  return (
    <>
      <HudSteps ariaLabel={t('hudB.measure.stepsAria')}>
        <span
          data-step-state={sel1 ? 'done' : 'active'}
          style={hudStepSegmentStateStyle('analysis', step1Active, Boolean(sel1), false, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={sel1 ? () => removeSelection(0) : undefined}
            style={hudStepHitStateBtnStyle('analysis', step1Active, Boolean(sel1))}
            title={sel1 ? t('hudB.measure.clickToClear', { label: sel1.label }) : t('hudB.measure.pick1stTip')}
          >
            <HudStepBadge step={1} active={step1Active} done={Boolean(sel1)} category="analysis" />
            {sel1 ? (
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: '#38bdf8',
                  flexShrink: 0,
                }}
              />
            ) : null}
            <span style={hudStepTextStyle}>{sel1 ? sel1.label : t('hudB.measure.entity1')}</span>
          </button>
          {sel1 ? (
            <button
              type="button"
              aria-label={t('hudB.measure.removeFirst')}
              title={t('hudB.measure.removeFirst')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => removeSelection(0)}
              style={slotRemoveBtn}
            >
              ×
            </button>
          ) : null}
        </span>

        <span
          data-step-state={sel2 ? 'done' : step2Active ? 'active' : 'missing'}
          style={hudStepSegmentStateStyle('analysis', step2Active, Boolean(sel2), true, isVertical)}
        >
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={sel2 ? () => removeSelection(1) : undefined}
            style={hudStepHitStateBtnStyle('analysis', step2Active, Boolean(sel2))}
            title={sel2 ? t('hudB.measure.clickToClear', { label: sel2.label }) : t('hudB.measure.pick2ndTip')}
          >
            <HudStepBadge step={2} active={step2Active} done={Boolean(sel2)} category="analysis" />
            {sel2 ? (
              <span
                aria-hidden="true"
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: '#2dd4bf',
                  flexShrink: 0,
                }}
              />
            ) : null}
            <span style={hudStepTextStyle}>{sel2 ? sel2.label : t('hudB.measure.entity2')}</span>
          </button>
          {sel2 ? (
            <button
              type="button"
              aria-label={t('hudB.measure.removeSecond')}
              title={t('hudB.measure.removeSecond')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => removeSelection(1)}
              style={slotRemoveBtn}
            >
              ×
            </button>
          ) : null}
        </span>
      </HudSteps>

      {!sel1 ? (
        <HudStatusPill active>
          <span
            style={{
              padding: isVertical ? 0 : '0 6px',
              fontSize: 11.5,
              color: cssVar('text-muted'),
            }}
          >
            {t('hudB.measure.pickPrompt')}
          </span>
        </HudStatusPill>
      ) : null}

      {result ? (
        <HudSection divided horizontalFullRow>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              width: isVertical ? '100%' : 'auto',
            }}
          >
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 700,
                color: cssVar('text-muted'),
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
              }}
            >
              {result.summaryTitle}
            </span>
            {copiedHint ? (
              <span
                role="status"
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: cssVar('palette-analysis'),
                }}
              >
                {copiedHint}
              </span>
            ) : null}
          </div>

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
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => copyValue(m.copyValue, m.label)}
                title={t('hudB.measure.tapToCopy', { label: m.label })}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  height: isVertical ? 28 : 24,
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
                    fontVariantNumeric: 'tabular-nums',
                    fontWeight: m.accent ? 700 : 600,
                    color: m.accent ? cssVar('palette-analysis') : cssVar('text'),
                  }}
                >
                  {m.value}
                </span>
              </button>
            ))}
          </div>
        </HudSection>
      ) : null}

      {selections.length > 0 ? (
        <HudActions>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={clearSelections}
            style={hudCancelBtnStyle}
            title={t('hudB.measure.clearSelections')}
          >
            {t('hudB.sketchPatternPath.clear')}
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
  fontSize: 13,
  lineHeight: 1,
  padding: '0 6px 0 2px',
  cursor: 'pointer',
  flexShrink: 0,
};
