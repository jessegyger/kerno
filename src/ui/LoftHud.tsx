import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { useKernelStore } from '../kernel/client';
import type { LoftEndCondition, LoftOperation } from '../solid/loft';
import { lastSolidBodyId } from '../solid/extrude';
import { loftEndChoices, useLoftStore } from '../solid/loftSession';
import { bindDraggedInput } from './dragInput';
import {
  HudActions,
  HudCheckbox,
  HudPair,
  HudSection,
  HudSegmented,
  HudStepBadge,
  HudSteps,
  ToolHudShell,
  adaptiveModeBtnStyle,
  hudStepHitStateBtnStyle,
  hudStepSegmentStateStyle,
  hudStepTextStyle,
  useHudLayout,
  useIsPhoneHorizontal,
} from './ToolHudShell';
import { VariableOfferInput } from './VariableOfferInput';
import { hudAccent, hudCommitBtnStyle } from './hudStyles';
import { cssVar } from './theme';
import { useT, type I18nKey } from '../i18n';

const END_LABEL_KEYS: Record<LoftEndCondition, I18nKey> = {
  free: 'hud.loft.endFree',
  direction: 'hud.loft.endDirection',
  tangent: 'hud.loft.endTangent',
};

const END_TITLE_KEYS: Record<LoftEndCondition, I18nKey> = {
  free: 'hud.loft.endFreeTitle',
  direction: 'hud.loft.endDirectionTitle',
  tangent: 'hud.loft.endTangentTitle',
};

/**
 * Loft HUD. Ordered profiles (each with reorder, twist angle, and remove),
 * end conditions, options, operation, and OK.
 */
export function LoftHud() {
  const t = useT();
  const active = useLoftStore((s) => s.active);
  const editingId = useLoftStore((s) => s.editingId);
  const sections = useLoftStore((s) => s.sections);
  const activeSectionIndex = useLoftStore((s) => s.activeSectionIndex);
  const start = useLoftStore((s) => s.start);
  const end = useLoftStore((s) => s.end);
  const closed = useLoftStore((s) => s.closed);
  const transition = useLoftStore((s) => s.transition);
  const operation = useLoftStore((s) => s.operation);
  const error = useLoftStore((s) => s.error);
  const store = useLoftStore.getState();
  const previewError = useKernelStore((s) => s.previewError);
  const hasBody = useDocumentStore((s) => !!lastSolidBodyId(s.document));

  const twistRefs = useRef<(HTMLInputElement | null)[]>([]);
  const [hotTwistIndex, setHotTwistIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!active) return;
    return bindDraggedInput('loft-twist', () => {
      const idx = useLoftStore.getState().activeSectionIndex;
      return idx !== null ? twistRefs.current[idx] ?? null : null;
    });
  }, [active]);

  if (!active) return null;

  const ready = sections.length >= 2;
  const startChoices = loftEndChoices(sections[0], closed, transition);
  const endChoices = loftEndChoices(sections[sections.length - 1], closed, transition);
  const message = error ?? (ready ? previewError : null);

  return (
    <ToolHudShell
      category="solid"
      toolId="loft"
      title={editingId ? t('hud.loft.titleEdit') : t('hud.loft.title')}
      onSubmit={() => store.commit()}
      onClose={() => store.close()}
      closeLabel={t('hud.loft.cancel')}
      error={message}
      verticalWidth={292}
    >
      <LoftHudBody
        sections={sections}
        activeSectionIndex={activeSectionIndex}
        start={start}
        end={end}
        startChoices={startChoices}
        endChoices={endChoices}
        closed={closed}
        transition={transition}
        operation={operation}
        hasBody={hasBody}
        ready={ready}
        hotTwistIndex={hotTwistIndex}
        twistRefs={twistRefs}
        setHotTwistIndex={setHotTwistIndex}
        store={store}
      />
    </ToolHudShell>
  );
}

function LoftHudBody({
  sections,
  activeSectionIndex,
  start,
  end,
  startChoices,
  endChoices,
  closed,
  transition,
  operation,
  hasBody,
  ready,
  hotTwistIndex,
  twistRefs,
  setHotTwistIndex,
  store,
}: {
  sections: ReturnType<typeof useLoftStore.getState>['sections'];
  activeSectionIndex: number | null;
  start: LoftEndCondition;
  end: LoftEndCondition;
  startChoices: LoftEndCondition[];
  endChoices: LoftEndCondition[];
  closed: boolean;
  transition: 'smooth' | 'ruled';
  operation: LoftOperation;
  hasBody: boolean;
  ready: boolean;
  hotTwistIndex: number | null;
  twistRefs: React.MutableRefObject<(HTMLInputElement | null)[]>;
  setHotTwistIndex: React.Dispatch<React.SetStateAction<number | null>>;
  store: ReturnType<typeof useLoftStore.getState>;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  const accent = hudAccent('solid');
  const stepActive = !ready;
  const stepText =
    sections.length === 0
      ? t('hud.loft.select2Profiles')
      : sections.length === 1
        ? t('hud.loft.oneProfilePickMore')
        : t('hud.loft.profilesCount', { count: sections.length });

  const stepsControl = (
    <HudSteps ariaLabel={t('hud.loft.selectionStepAria')}>
      <span
        data-step-state={ready ? 'done' : 'active'}
        style={hudStepSegmentStateStyle('solid', stepActive, ready, false, isVertical)}
      >
        <span
          aria-required={!ready ? true : undefined}
          title={
            ready
              ? t('hud.loft.stepDoneTip')
              : t('hud.loft.stepReqTip')
          }
          style={{
            ...hudStepHitStateBtnStyle('solid', stepActive, ready),
            cursor: 'default',
          }}
        >
          <HudStepBadge step={1} active={stepActive} done={ready} />
          <span style={hudStepTextStyle}>{stepText}</span>
        </span>
        {sections.length > 0 ? (
          <button
            type="button"
            aria-label={t('hud.loft.clearProfilesAria')}
            title={t('hud.loft.clearProfilesTitle')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => store.clearSections()}
            style={clearBtnStyle}
          >
            ×
          </button>
        ) : null}
      </span>
    </HudSteps>
  );

  return (
    <>
      {isPhoneHorizontal ? (
        <div style={{ display: 'flex', alignItems: 'center', width: '100%', gap: 5 }}>
          {stepsControl}
        </div>
      ) : (
        stepsControl
      )}

      {sections.length > 0 ? (
        <div
          style={
            isVertical
              ? { display: 'flex', flexDirection: 'column', gap: 5 }
              : {
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 6,
                  justifyContent: isPhoneHorizontal ? 'flex-start' : 'center',
                  width: isPhoneHorizontal ? '100%' : undefined,
                }
          }
        >
          {sections.map((item, index) => {
            const isActive = index === activeSectionIndex;
            const twistHot = hotTwistIndex === index;
            return (
              <span
                key={`${item.kind}-${index}-${item.kind === 'profile' ? item.key : item.face.faceName}`}
                style={{
                  ...chipStyle,
                  width: isVertical ? '100%' : undefined,
                  justifyContent: isVertical ? 'space-between' : undefined,
                  borderColor: isActive ? accent : cssVar('border'),
                  background: isActive ? `color-mix(in srgb, ${accent} 12%, transparent)` : cssVar('section-bg'),
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', minWidth: 0, flex: isVertical ? 1 : undefined }}>
                  <button
                    type="button"
                    aria-label={t('hud.loft.moveEarlierAria', { num: index + 1 })}
                    title={t('hud.loft.moveEarlierTitle')}
                    disabled={index === 0}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => store.moveSection(index, -1)}
                    style={{ ...chipBtnStyle, opacity: index === 0 ? 0.3 : 0.8 }}
                  >
                    ‹
                  </button>
                  <button
                    type="button"
                    title={t('hud.loft.selectProfileRingTitle')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => store.setActiveSection(index)}
                    style={{
                      ...chipLabelBtnStyle,
                      color: isActive ? accent : 'inherit',
                      fontWeight: isActive ? 600 : 500,
                      flex: isVertical ? 1 : undefined,
                      textAlign: isVertical ? 'left' : 'center',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {index + 1}. {item.label}
                  </button>
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
                  <label
                    title={t('hud.loft.twistTitle', { num: index + 1 })}
                    style={{
                      ...twistBoxStyle,
                      borderColor: twistHot ? accent : cssVar('border'),
                    }}
                  >
                    <VariableOfferInput
                      ref={(el) => {
                        twistRefs.current[index] = el;
                      }}
                      value={item.twist}
                      placeholder="0"
                      aria-label={t('hud.loft.twistAria', { num: index + 1 })}
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                      onFocus={() => {
                        store.setActiveSection(index);
                        setHotTwistIndex(index);
                      }}
                      onBlur={() => setHotTwistIndex((cur) => (cur === index ? null : cur))}
                      onChange={(event) => store.setTwist(index, event.target.value, 'type')}
                      style={twistInputStyle}
                    />
                    <span style={twistUnitStyle}>°</span>
                  </label>
                  <button
                    type="button"
                    aria-label={t('hud.loft.moveLaterAria', { num: index + 1 })}
                    title={t('hud.loft.moveLaterTitle')}
                    disabled={index === sections.length - 1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => store.moveSection(index, 1)}
                    style={{ ...chipBtnStyle, opacity: index === sections.length - 1 ? 0.3 : 0.8 }}
                  >
                    ›
                  </button>
                  <button
                    type="button"
                    aria-label={t('hud.loft.removeProfileAria', { num: index + 1 })}
                    title={t('hud.loft.removeProfileTitle')}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => store.removeSection(index)}
                    style={chipBtnStyle}
                  >
                    ×
                  </button>
                </span>
              </span>
            );
          })}
        </div>
      ) : null}

      <HudSection divided horizontalFullRow>
        <EndChoice
          label={t('hud.loft.start')}
          value={start}
          choices={startChoices}
          onPick={(value) => store.setStart(value)}
        />
        <EndChoice label={t('hud.loft.end')} value={end} choices={endChoices} onPick={(value) => store.setEnd(value)} />
      </HudSection>

      <HudPair>
        <HudCheckbox
          checked={closed}
          disabled={sections.length < 3}
          onChange={(checked) => store.setClosed(checked)}
          label={t('hud.loft.closed')}
          title={t('hud.loft.closedTitle')}
        />
        <HudCheckbox
          checked={transition === 'ruled'}
          onChange={(checked) => store.setTransition(checked ? 'ruled' : 'smooth')}
          label={t('hud.loft.ruled')}
          title={t('hud.loft.ruledTitle')}
        />
      </HudPair>

      <HudSection title={t('hud.common.operation')} divided={false}>
        <HudSegmented connected ariaLabel={t('hud.loft.opAria')}>
          {([
            ['join', t('hud.common.join')],
            ['cut', t('hud.common.cut')],
            ['intersect', t('hud.common.intersect')],
            ['new', t('hud.common.new')],
          ] as const).map(([id, label]) => {
            const disabled = (id === 'cut' || id === 'intersect' || id === 'join') && !hasBody;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={operation === id}
                disabled={disabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => store.setOperation(id as LoftOperation)}
                style={{
                  ...adaptiveModeBtnStyle('solid', operation === id, layout),
                  height: isVertical ? 28 : 26,
                  padding: isVertical || isPhoneHorizontal ? '0 5px' : '0 8px',
                  fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
                  opacity: disabled ? 0.42 : 1,
                  cursor: disabled ? 'default' : 'pointer',
                }}
              >
                {label}
              </button>
            );
          })}
        </HudSegmented>
      </HudSection>

      <HudActions>
        <button
          type="submit"
          disabled={!ready}
          title={!ready ? t('hud.loft.select2First') : t('hud.loft.createEnter')}
          style={hudCommitBtnStyle('solid', !ready)}
        >
          {t('common.ok')}
        </button>
      </HudActions>
    </>
  );
}

function EndChoice(props: {
  label: string;
  value: LoftEndCondition;
  choices: LoftEndCondition[];
  onPick: (value: LoftEndCondition) => void;
}) {
  const t = useT();
  const layout = useHudLayout();
  const isVertical = layout === 'vertical';
  const isPhoneHorizontal = useIsPhoneHorizontal();
  return (
    <HudSection title={props.label} divided={false}>
      <HudSegmented connected ariaLabel={t('hud.loft.conditionAria', { label: props.label })}>
        {props.choices.map((choice) => (
          <button
            key={choice}
            type="button"
            aria-pressed={props.value === choice}
            title={t(END_TITLE_KEYS[choice])}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onPick(choice)}
            style={{
              ...adaptiveModeBtnStyle('solid', props.value === choice, layout),
              height: isVertical ? 28 : 26,
              padding: isVertical || isPhoneHorizontal ? '0 6px' : '0 8px',
              fontSize: isVertical || isPhoneHorizontal ? 11 : 11.5,
            }}
          >
            {t(END_LABEL_KEYS[choice])}
          </button>
        ))}
      </HudSegmented>
    </HudSection>
  );
}

const clearBtnStyle: CSSProperties = {
  height: '100%',
  padding: '0 6px 0 2px',
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  opacity: 0.7,
  font: 'inherit',
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
  flexShrink: 0,
};

const chipStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  height: 28,
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('section-bg'),
  fontSize: 12,
  whiteSpace: 'nowrap',
};

const chipBtnStyle: CSSProperties = {
  height: '100%',
  minWidth: 20,
  padding: '0 4px',
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 13,
  lineHeight: 1,
  cursor: 'pointer',
};

const chipLabelBtnStyle: CSSProperties = {
  height: '100%',
  padding: '0 4px',
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const twistBoxStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  height: 20,
  margin: '0 2px',
  padding: '0 4px 0 2px',
  borderRadius: 4,
  border: `1px solid ${cssVar('border')}`,
  background: cssVar('input-bg'),
};

const twistInputStyle: CSSProperties = {
  width: 36,
  height: '100%',
  border: 'none',
  background: 'transparent',
  outline: 'none',
  padding: '0 2px',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 11,
  fontWeight: 500,
  color: cssVar('text'),
  textAlign: 'right',
};

const twistUnitStyle: CSSProperties = {
  fontSize: 11,
  color: cssVar('text-muted'),
  userSelect: 'none',
};
