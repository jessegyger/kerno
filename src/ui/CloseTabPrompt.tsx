/**
 * Styled themed confirmation modal when closing a tab with unsaved changes (`*`).
 * Offers Save (with an inline name field if still Untitled), Don't Save, and Cancel.
 */
import React, { useEffect, useRef, useState } from 'react';
import { designById, validateDesignName } from '../core/io/designLibrary';
import { useDocumentStore } from '../core/commands/store';
import { useT } from '../i18n';
import { useDesignStore } from '../session/designStore';
import { useCloudStore } from '../cloud/cloudStore';
import { cssVar } from './theme';

export function CloseTabPrompt() {
  const closePromptId = useDesignStore((s) => s.closePromptId);
  const index = useDesignStore((s) => s.index);
  const activeId = useDesignStore((s) => s.activeId);
  const activeDocName = useDocumentStore((s) => s.document.name);
  const cancelCloseTab = useDesignStore((s) => s.cancelCloseTab);
  const confirmCloseTabSave = useDesignStore((s) => s.confirmCloseTabSave);
  const confirmCloseTabDiscard = useDesignStore((s) => s.confirmCloseTabDiscard);
  const cloudUser = useCloudStore((s) => s.user);
  const t = useT();

  const summary = closePromptId ? designById(index, closePromptId) : null;
  const currentName =
    closePromptId && closePromptId === activeId
      ? activeDocName
      : summary?.name ?? t('ws.closeTab.untitled');
  const needsName = Boolean(closePromptId && summary && summary.named !== true);
  const isCloudSynced = Boolean(cloudUser && summary?.cloudSynced);

  const [draft, setDraft] = useState(currentName);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!closePromptId) return;
    setDraft(currentName);
    setTouched(false);
    setError(null);
    setBusy(false);
  }, [closePromptId, currentName]);

  useEffect(() => {
    if (!closePromptId || !needsName) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [closePromptId, needsName]);

  useEffect(() => {
    if (!closePromptId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelCloseTab();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [closePromptId, cancelCloseTab]);

  if (!closePromptId) return null;

  const liveError = needsName && touched ? validateDesignName(index, draft, closePromptId) : null;

  const handleSave = async () => {
    if (busy) return;
    if (needsName) {
      setTouched(true);
      const err = validateDesignName(index, draft, closePromptId);
      if (err) {
        setError(err);
        return;
      }
    }
    setBusy(true);
    const message = await confirmCloseTabSave(closePromptId, needsName ? draft : undefined);
    if (message) {
      setError(message);
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    if (busy) return;
    setBusy(true);
    await confirmCloseTabDiscard(closePromptId);
  };

  return (
    <div
      style={overlay}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget && !busy) cancelCloseTab();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={needsName ? t('ws.closeTab.ariaUntitled') : t('ws.closeTab.ariaNamed', { name: currentName })}
        onSubmit={(event) => {
          event.preventDefault();
          void handleSave();
        }}
        style={panel}
      >
        <h2 style={title}>
          {needsName ? t('ws.closeTab.titleUntitled') : t('ws.closeTab.titleNamed', { name: currentName })}
        </h2>
        <p style={hint}>
          {needsName
            ? t('ws.closeTab.hintUntitled')
            : isCloudSynced
              ? t('ws.closeTab.hintCloud')
              : t('ws.closeTab.hintLocal')}
        </p>

        {needsName ? (
          <>
            <input
              ref={inputRef}
              value={draft}
              aria-label={t('ws.namePrompt.designNameAria')}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setDraft(event.target.value);
                setTouched(true);
                setError(null);
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelCloseTab();
                }
              }}
              style={{ ...input, borderColor: error || liveError ? cssVar('danger-border') : cssVar('accent-border') }}
            />
            {error || liveError ? (
              <span role="alert" style={errorText}>
                {error ?? liveError}
              </span>
            ) : null}
          </>
        ) : null}

        <div style={row}>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDiscard()}
            style={discardBtn}
          >
            {t('ws.closeTab.dontSave')}
          </button>
          <div style={rightActions}>
            <button
              type="button"
              disabled={busy}
              onClick={cancelCloseTab}
              style={cancelBtn}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={busy}
              style={saveBtn}
            >
              {busy ? t('ws.closeTab.saving') : t('common.save')}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

const overlay: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 208,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  background: cssVar('overlay'),
};

const panel: React.CSSProperties = {
  width: 348,
  maxWidth: 'calc(100vw - 32px)',
  padding: '16px 18px 14px',
  borderRadius: 10,
  border: `1px solid ${cssVar('border-strong')}`,
  background: cssVar('surface-solid'),
  boxShadow: cssVar('shadow'),
  color: cssVar('text'),
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
};

const title: React.CSSProperties = {
  margin: 0,
  fontSize: 13.5,
  fontWeight: 600,
  lineHeight: 1.35,
  overflowWrap: 'anywhere',
};

const hint: React.CSSProperties = {
  margin: 0,
  fontSize: 11.5,
  lineHeight: 1.4,
  color: cssVar('text-muted'),
};

const input: React.CSSProperties = {
  height: 30,
  padding: '0 8px',
  borderRadius: 6,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 12.5,
  fontFamily: 'inherit',
  outline: 'none',
};

const errorText: React.CSSProperties = {
  fontSize: 10.5,
  lineHeight: 1.3,
  color: cssVar('danger'),
};

const row: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  marginTop: 6,
};

const rightActions: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 6,
};

const discardBtn: React.CSSProperties = {
  height: 28,
  padding: '0 10px',
  borderRadius: 6,
  border: `1px solid ${cssVar('danger-border')}`,
  background: cssVar('danger-soft'),
  color: cssVar('danger'),
  fontSize: 11.5,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
};

const cancelBtn: React.CSSProperties = {
  height: 28,
  padding: '0 10px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 11.5,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
};

const saveBtn: React.CSSProperties = {
  height: 28,
  padding: '0 12px',
  borderRadius: 6,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 11.5,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
};
