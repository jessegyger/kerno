/**
 * Rebuild button in the timeline's control rail.
 *
 * Always available for a clean rebuild. It pulses gently when the open design was loaded
 * from cached geometry that a later kernel or Kerno change affects (only changes that touch a
 * feature type the design uses count), so the model on screen may differ from a fresh build.
 */
import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useDocumentStore } from '../core/commands/store';
import { t as i18nT, useT } from '../i18n';
import { useKernelStore } from '../kernel/client';
import type { CheckpointStaleInfo } from '../kernel/worker';
import { cssVar } from './theme';

export type RebuildButtonMode = 'idle' | 'stale' | 'busy';

/** What the button shows. Pure, so the rail and its tests agree. */
export function rebuildButtonState(input: {
  stale: CheckpointStaleInfo | null;
  docId: string;
  status: string;
  waiting: boolean;
  rebuilding: boolean;
}): { mode: RebuildButtonMode; disabled: boolean; title: string } {
  const busy =
    input.rebuilding ||
    input.status === 'regenerating' ||
    input.status === 'loading_worker' ||
    input.status === 'loading_model';
  if (input.rebuilding && busy) {
    return { mode: 'busy', disabled: true, title: i18nT('ws.rebuild.updating') };
  }
  const stale = input.stale && input.stale.docId === input.docId ? input.stale : null;
  const disabled = busy || input.waiting;
  if (stale) {
    return { mode: 'stale', disabled, title: staleTitle(stale) };
  }
  return {
    mode: 'idle',
    disabled,
    title: disabled ? i18nT('ws.rebuild.waiting') : i18nT('ws.rebuild.rebuildDesign'),
  };
}

function staleTitle(stale: CheckpointStaleInfo): string {
  const lines = [i18nT('ws.rebuild.updateGeometry')];
  if (stale.storedVersion && stale.storedVersion !== stale.currentVersion) {
    lines.push(
      i18nT('ws.rebuild.builtWith', {
        stored: stale.storedVersion,
        current: stale.currentVersion,
      }),
    );
  }
  if (stale.reasons.length > 0) {
    lines.push(i18nT('ws.rebuild.changedSince', { reasons: stale.reasons.join(', ') }));
  }
  lines.push(i18nT('ws.rebuild.clickToRebuild'));
  return lines.join('\n');
}

const PULSE_CSS = `
  @keyframes gcad-rebuild-pulse {
    0%, 100% { box-shadow: 0 0 0 0 transparent; background: transparent; }
    50% { box-shadow: 0 0 0 2px rgba(245, 158, 11, 0.55); background: rgba(245, 158, 11, 0.16); }
  }
  @keyframes gcad-rebuild-spin { to { transform: rotate(360deg); } }
  .gcad-rebuild-btn[data-mode='stale'] { animation: gcad-rebuild-pulse 2.4s ease-in-out infinite; }
  .gcad-rebuild-btn[data-mode='busy'] svg { animation: gcad-rebuild-spin 0.9s linear infinite; }
  @media (prefers-reduced-motion: reduce) {
    .gcad-rebuild-btn[data-mode='stale'] {
      animation: none;
      background: rgba(245, 158, 11, 0.16);
      box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.55);
    }
    .gcad-rebuild-btn[data-mode='busy'] svg { animation: none; }
  }
`;

export const RebuildButton: React.FC = () => {
  const t = useT();
  const docId = useDocumentStore((s) => s.document.id);
  const stale = useKernelStore((s) => s.geometryStale);
  const status = useKernelStore((s) => s.status);
  const waiting = useKernelStore((s) => s.hydratedFromCache);
  const [rebuilding, setRebuilding] = useState(false);

  useEffect(() => {
    if (rebuilding && (status === 'ready' || status === 'error' || status === 'idle')) {
      setRebuilding(false);
    }
  }, [rebuilding, status]);

  const state = rebuildButtonState({ stale, docId, status, waiting, rebuilding });

  const onClick = () => {
    if (state.disabled) return;
    setRebuilding(true);
    useKernelStore.getState().benchmarkRegen(useDocumentStore.getState().document);
  };

  return (
    <>
      <style>{PULSE_CSS}</style>
      <button
        type="button"
        className="gcad-rebuild-btn"
        data-mode={state.mode}
        aria-label={state.mode === 'stale' ? t('ws.rebuild.updateGeometry') : t('ws.rebuild.rebuildDesign')}
        title={state.title}
        onClick={onClick}
        disabled={state.disabled}
        style={{
          width: 22,
          height: 22,
          padding: 0,
          flex: 'none',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 5,
          border: 'none',
          background: 'transparent',
          color:
            state.mode === 'stale'
              ? '#f59e0b'
              : state.mode === 'busy'
                ? cssVar('accent')
                : cssVar('text-muted'),
          opacity: state.disabled && state.mode !== 'busy' ? 0.35 : 1,
          cursor: state.disabled ? 'default' : 'pointer',
        }}
      >
        <RefreshCw size={12} />
      </button>
    </>
  );
};
