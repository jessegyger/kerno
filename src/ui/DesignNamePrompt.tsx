/**
 * The first save of an unnamed design asks for a name before it saves.
 * A small themed dialog: type a name, press Save.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useDocumentStore } from '../core/commands/store';
import { validateDesignName } from '../core/io/designLibrary';
import { useT } from '../i18n';
import { useDesignStore } from '../session/designStore';
import { cssVar } from './theme';

export function DesignNamePrompt() {
  const open = useDesignStore((s) => s.namePrompt);
  const name = useDocumentStore((s) => s.document.name);
  const index = useDesignStore((s) => s.index);
  const activeId = useDesignStore((s) => s.activeId);
  const closeNamePrompt = useDesignStore((s) => s.closeNamePrompt);
  const saveNamePrompt = useDesignStore((s) => s.saveNamePrompt);
  const t = useT();

  const [draft, setDraft] = useState(name);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(name);
    setTouched(false);
    setError(null);
  }, [open, name]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const liveError = touched ? validateDesignName(index, draft, activeId) : null;

  const submit = () => {
    setTouched(true);
    const message = saveNamePrompt(draft);
    if (message) setError(message);
  };

  return (
    <div
      style={overlay}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) closeNamePrompt();
      }}
    >
      <form
        role="dialog"
        aria-label={t('ws.namePrompt.title')}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        style={panel}
      >
        <h2 style={title}>{t('ws.namePrompt.title')}</h2>
        <p style={hint}>{t('ws.namePrompt.hint')}</p>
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
              closeNamePrompt();
            }
          }}
          style={{ ...input, borderColor: liveError ? cssVar('danger-border') : cssVar('accent-border') }}
        />
        {liveError ? (
          <span role="alert" style={errorText}>
            {error ?? liveError}
          </span>
        ) : null}
        <div style={row}>
          <button type="button" onClick={closeNamePrompt} style={cancel}>
            {t('common.cancel')}
          </button>
          <button type="submit" style={save}>
            {t('common.save')}
          </button>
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
  width: 320,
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
  fontSize: 14,
  fontWeight: 600,
};

const hint: React.CSSProperties = {
  margin: 0,
  fontSize: 11,
  color: cssVar('text-muted'),
};

const input: React.CSSProperties = {
  height: 30,
  padding: '0 8px',
  borderRadius: 6,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('chrome'),
  color: cssVar('text'),
  fontSize: 13,
  fontFamily: 'inherit',
  outline: 'none',
};

const errorText: React.CSSProperties = {
  fontSize: 10,
  lineHeight: 1.3,
  color: cssVar('danger'),
};

const row: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'flex-end',
  gap: 6,
  marginTop: 2,
};

const cancel: React.CSSProperties = {
  height: 28,
  padding: '0 12px',
  borderRadius: 6,
  border: `1px solid ${cssVar('border')}`,
  background: 'transparent',
  color: cssVar('text-muted'),
  fontSize: 12,
  fontFamily: 'inherit',
  cursor: 'pointer',
};

const save: React.CSSProperties = {
  height: 28,
  padding: '0 14px',
  borderRadius: 6,
  border: `1px solid ${cssVar('accent-border')}`,
  background: cssVar('accent-soft'),
  color: cssVar('accent'),
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
};
