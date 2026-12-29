import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy, X } from 'lucide-react';
import { useT } from '../i18n';
import { useKernelStore } from '../kernel/client';
import { useDesignStore } from '../session/designStore';
import { useFilletStore } from '../solid/filletSession';
import { cssVar } from './theme';
import { latestHudError, useHudErrorStore } from './hudErrorStore';
import { ERROR_BOTTOM } from './chromeLayout';

/**
 * A short error line in the lower left, clear of the browser, AI button, and timeline.
 * The words can be selected. Copy and Dismiss are tiny icons beside it.
 */
export function ErrorCopy() {
  const t = useT();
  const activeDesignId = useDesignStore((s) => s.activeId);
  const drawerOpen = useDesignStore((s) => s.drawerOpen);
  const drawerWidth = useDesignStore((s) => s.drawerWidth);
  const filletActive = useFilletStore((s) => s.active);
  const filletError = useFilletStore((s) => s.error || s.limitWarning);
  const hudError = useHudErrorStore(latestHudError);
  const pulseNonce = useHudErrorStore((s) => s.pulseNonce);
  const previewError = useKernelStore((s) => s.previewError);
  const commitError = useKernelStore((s) => s.commitError);
  const features = useKernelStore((s) => s.features);
  const [copied, setCopied] = useState(false);
  const [pulsing, setPulsing] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [browserClearLeft, setBrowserClearLeft] = useState<number>(0);
  const rootRef = useRef<HTMLParagraphElement | null>(null);

  const featureError = [...features].reverse().find((feature) => feature.status === 'error' && feature.statusMessage);
  // A cancelled edit keeps its message after the tool closes and the feature is gone.
  // A working fillet preview must not keep an older feature error on screen.
  // Active tool HUDs report their errors here via useHudErrorStore so every tool uses one place.
  const message =
    commitError ||
    hudError ||
    (filletActive ? filletError || previewError : featureError?.statusMessage || null);

  useEffect(() => {
    if (pulseNonce === 0) return;
    setDismissed(null);
    setPulsing(true);
    const id = window.setTimeout(() => setPulsing(false), 650);
    return () => window.clearTimeout(id);
  }, [pulseNonce]);

  // Reset dismissal when switching designs or when the error clears/changes.
  useEffect(() => {
    setDismissed(null);
  }, [activeDesignId]);

  useEffect(() => {
    if (!message || (dismissed && dismissed !== message)) {
      setDismissed(null);
    }
  }, [message, dismissed]);

  // Push the error message to the right of the Browser panel whenever the Browser extends
  // down into the error banner's vertical zone.
  useLayoutEffect(() => {
    if (!message || dismissed === message) {
      setBrowserClearLeft(0);
      return;
    }
    const measure = () => {
      const browserEl = document.querySelector<HTMLElement>('aside[aria-label="Browser"]');
      const errEl = rootRef.current;
      if (!browserEl || !errEl) {
        setBrowserClearLeft(0);
        return;
      }
      const bRect = browserEl.getBoundingClientRect();
      const eRect = errEl.getBoundingClientRect();
      const overlapsVertically = bRect.bottom + 6 > eRect.top && bRect.top < eRect.bottom;
      if (overlapsVertically && bRect.width > 0) {
        const needed = Math.ceil(bRect.right) + 12;
        setBrowserClearLeft((prev) => (Math.abs(prev - needed) >= 1 ? needed : prev));
      } else {
        setBrowserClearLeft((prev) => (prev !== 0 ? 0 : prev));
      }
    };
    measure();
    const browserEl = document.querySelector<HTMLElement>('aside[aria-label="Browser"]');
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && browserEl) ro.observe(browserEl);
    if (ro && rootRef.current) ro.observe(rootRef.current);
    window.addEventListener('resize', measure);
    window.addEventListener('gcad:chrome', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('gcad:chrome', measure);
    };
  }, [message, dismissed, drawerOpen, drawerWidth]);

  if (!message || dismissed === message) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  };

  const dismiss = () => {
    setDismissed(message);
    if (commitError === message || previewError === message) {
      useKernelStore.setState({
        ...(commitError === message ? { commitError: null } : {}),
        ...(previewError === message ? { previewError: null } : {}),
      });
    }
  };

  const iconBtnStyle = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 14,
    height: 14,
    padding: 0,
    border: 'none',
    background: 'none',
    color: cssVar('text-muted'),
    cursor: 'pointer',
    verticalAlign: '-2px',
  } as const;

  const drawerClearLeft = drawerOpen ? drawerWidth + 12 : 0;
  const minClearLeft = Math.max(browserClearLeft, drawerClearLeft);
  const leftExpr =
    minClearLeft > 0
      ? `max(var(--gcad-ai-error-left, 10px), ${minClearLeft}px)`
      : 'var(--gcad-ai-error-left, 10px)';

  return (
    <p
      ref={rootRef}
      aria-label={t('common.error')}
      style={{
        position: 'absolute',
        left: leftExpr,
        bottom: `var(--gcad-ai-error-bottom, ${ERROR_BOTTOM})`,
        zIndex: 60,
        maxWidth: 320,
        margin: 0,
        padding: '5px 22px 5px 8px',
        borderRadius: 6,
        background: cssVar('chrome'),
        border: `1px solid ${cssVar('danger-border')}`,
        boxShadow: pulsing ? `0 0 0 2px ${cssVar('danger-border')}` : 'none',
        fontSize: 11,
        lineHeight: 1.35,
        color: cssVar('danger'),
        userSelect: 'text',
        WebkitUserSelect: 'text',
        cursor: 'text',
        transition: 'left 140ms ease, box-shadow 180ms ease',
      }}
    >
      {message}{' '}
      <button
        type="button"
        aria-label={copied ? t('common.copied') : t('ws.errorCopy.copyError')}
        title={copied ? t('common.copied') : t('common.copy')}
        onClick={copy}
        style={{ ...iconBtnStyle, color: cssVar('text') }}
      >
        {copied ? <Check size={11} strokeWidth={2} /> : <Copy size={11} strokeWidth={2} />}
      </button>{' '}
      <button
        type="button"
        aria-label={t('ws.errorCopy.dismissError')}
        title={t('ws.errorCopy.dismiss')}
        onClick={dismiss}
        style={{
          ...iconBtnStyle,
          position: 'absolute',
          top: 4,
          right: 4,
        }}
      >
        <X size={11} strokeWidth={2} />
      </button>
    </p>
  );
}
