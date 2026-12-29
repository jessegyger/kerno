import { Compass, RotateCcw } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { usePrintOrientationStore } from '../print/printOrientationSession';
import { HudActions, HudStatusPill, ToolHudShell, useHudLayout } from './ToolHudShell';
import { hudCommitBtnStyle, hudModeBtnStyle } from './hudStyles';
import { cssVar } from './theme';
import { useT } from '../i18n';

export function PrintOrientationHud() {
  const t = useT();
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
      title={t('hudB.printOrient.title')}
      onSubmit={close}
      onClose={close}
      closeLabel={t('hudB.printOrient.close')}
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
  const t = useT();
  const layout = useHudLayout();
  const statusText = showOrigin
    ? targetBodyName
      ? t('hudB.printOrient.statusOriginBody', { body: targetBodyName })
      : t('hudB.printOrient.statusOrigin')
    : targetBodyName
      ? hasCustomOrientation
        ? t('hudB.printOrient.statusCustomBody', { body: targetBodyName })
        : t('hudB.printOrient.statusDefaultBody', { body: targetBodyName })
      : t('hudB.printOrient.statusDefault');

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
          title={t('hudB.printOrient.originTip')}
        >
          <Compass size={12} />
          <span>{t('hudB.cplane.origin')}</span>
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
            title={t('hudB.printOrient.resetTip')}
          >
            <RotateCcw size={12} />
            <span>{t('common.reset')}</span>
          </button>
        ) : null}
        <button type="button" onClick={onDone} style={hudCommitBtnStyle('solid')}>
          {t('common.done')}
        </button>
      </HudActions>
    </>
  );
}
