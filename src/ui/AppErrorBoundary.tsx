/**
 * Last line of defence: a render error should show a way out, never a blank page.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { t } from '../i18n';
import { cssVar } from './theme';

interface AppErrorBoundaryState {
  error: Error | null;
  copied: boolean;
  copiedShort: boolean;
  showDetails: boolean;
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null, copied: false, copiedShort: false, showDetails: false };

  static getDerivedStateFromError(error: Error): Partial<AppErrorBoundaryState> {
    return { error, copied: false, copiedShort: false, showDetails: false };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[gcad] render error', error, info);
  }

  private handleCopy = (): void => {
    const { error } = this.state;
    if (!error) return;
    const text = error.stack ? `${error.message}\n\n${error.stack}` : error.message;
    void navigator.clipboard?.writeText(text).then(
      () => {
        this.setState({ copied: true });
        window.setTimeout(() => this.setState({ copied: false }), 1500);
      },
      () => {},
    );
  };

  private handleCopyShort = (): void => {
    const { error } = this.state;
    if (!error) return;
    void navigator.clipboard?.writeText(error.message).then(
      () => {
        this.setState({ copiedShort: true });
        window.setTimeout(() => this.setState({ copiedShort: false }), 1500);
      },
      () => {},
    );
  };

  render(): ReactNode {
    const { error, copied, copiedShort, showDetails } = this.state;
    if (!error) return this.props.children;
    const fullText = error.stack ? `${error.message}\n\n${error.stack}` : error.message;
    return (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: cssVar('app-bg'),
          color: cssVar('text'),
          padding: 24,
        }}
      >
        <div style={{ maxWidth: 520, width: '100%' }}>
          <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>{t('ws.errorBoundary.title')}</div>
          <p style={{ fontSize: 12, color: cssVar('text-muted'), margin: '0 0 12px' }}>
            {t('ws.errorBoundary.body')}
          </p>
          <div style={{ position: 'relative', margin: '0 0 10px' }}>
            <pre
              style={{
                fontSize: 11,
                color: cssVar('text-faint'),
                whiteSpace: 'pre-wrap',
                maxHeight: showDetails ? 320 : 120,
                overflow: 'auto',
                margin: 0,
                padding: '8px 28px 8px 10px',
                borderRadius: 6,
                border: `1px solid ${cssVar('border')}`,
                background: cssVar('surface'),
                userSelect: 'text',
                WebkitUserSelect: 'text',
                cursor: 'text',
              }}
            >
              {showDetails ? fullText : error.message}
            </pre>
            <button
              type="button"
              onClick={this.handleCopyShort}
              title={copiedShort ? t('common.copied') : t('ws.errorBoundary.copyMessage')}
              aria-label={copiedShort ? t('ws.errorBoundary.copiedMessage') : t('ws.errorBoundary.copyMessage')}
              style={{
                position: 'absolute',
                top: 6,
                right: 6,
                width: 18,
                height: 18,
                padding: 0,
                border: 'none',
                borderRadius: 4,
                background: 'transparent',
                color: cssVar('text-muted'),
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              {copiedShort ? <Check size={12} /> : <Copy size={12} />}
            </button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                height: 30,
                padding: '0 14px',
                borderRadius: 6,
                border: `1px solid ${cssVar('accent')}`,
                background: cssVar('accent'),
                color: cssVar('accent-text'),
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t('ws.errorBoundary.reload')}
            </button>
            <button
              type="button"
              onClick={this.handleCopy}
              style={{
                height: 30,
                padding: '0 12px',
                borderRadius: 6,
                border: `1px solid ${cssVar('border-strong')}`,
                background: cssVar('surface'),
                color: cssVar('text'),
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {copied ? t('common.copied') : t('ws.errorBoundary.copyFullError')}
            </button>
            {error.stack ? (
              <button
                type="button"
                onClick={() => this.setState((s) => ({ showDetails: !s.showDetails }))}
                style={{
                  height: 30,
                  padding: '0 10px',
                  borderRadius: 6,
                  border: 'none',
                  background: 'transparent',
                  color: cssVar('text-muted'),
                  fontSize: 11.5,
                  cursor: 'pointer',
                }}
              >
                {showDetails ? t('ws.errorBoundary.hideDetails') : t('ws.errorBoundary.showDetails')}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }
}
