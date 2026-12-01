import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useKernelStore } from '../kernel/client';
import { useFilletStore } from '../solid/filletSession';
import { cssVar } from './theme';
import { ERROR_BOTTOM } from './chromeLayout';

/**
 * A short error line in the lower left, clear of the browser and the timeline.
 * The words can be selected. Copy is a tiny icon.
 */
export function ErrorCopy() {
  const filletActive = useFilletStore((s) => s.active);
  const filletError = useFilletStore((s) => s.error || s.limitWarning);
  const previewError = useKernelStore((s) => s.previewError);
  const commitError = useKernelStore((s) => s.commitError);
  const features = useKernelStore((s) => s.features);
  const [copied, setCopied] = useState(false);

  const featureError = [...features].reverse().find((feature) => feature.status === 'error' && feature.statusMessage);
  // A cancelled edit keeps its message after the tool closes and the feature is gone.
  // A working fillet preview must not keep an older feature error on screen.
  const message = commitError || (filletActive ? filletError || previewError : featureError?.statusMessage || null);
  if (!message) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  };

  return (
    <p
      aria-label="Error"
      style={{
        position: 'absolute',
        left: 'var(--gcad-ai-error-left, 10px)',
        bottom: `var(--gcad-ai-error-bottom, ${ERROR_BOTTOM})`,
        zIndex: 46,
        maxWidth: 260,
        margin: 0,
        fontSize: 11,
        lineHeight: 1.35,
        color: cssVar('danger'),
        userSelect: 'text',
        WebkitUserSelect: 'text',
        cursor: 'text',
      }}
    >
      {message}{' '}
      <button
        type="button"
        aria-label={copied ? 'Copied' : 'Copy error'}
        title={copied ? 'Copied' : 'Copy'}
        onClick={copy}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 14,
          height: 14,
          padding: 0,
          border: 'none',
          background: 'none',
          color: cssVar('text'),
          cursor: 'pointer',
          verticalAlign: '-2px',
        }}
      >
        {copied ? <Check size={11} strokeWidth={2} /> : <Copy size={11} strokeWidth={2} />}
      </button>
    </p>
  );
}
