/**
 * Last line of defence: a render error should show a way out, never a blank page.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { cssVar } from './theme';

interface AppErrorBoundaryState {
  error: Error | null;
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[gcad] render error', error, info);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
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
        <div style={{ maxWidth: 520 }}>
          <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>Something went wrong</div>
          <p style={{ fontSize: 12, color: cssVar('text-muted'), margin: '0 0 12px' }}>
            The interface hit an error. Reload to continue; your designs are saved.
          </p>
          <pre
            style={{
              fontSize: 11,
              color: cssVar('text-faint'),
              whiteSpace: 'pre-wrap',
              maxHeight: 180,
              overflow: 'auto',
              margin: '0 0 14px',
            }}
          >
            {error.message}
          </pre>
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
            Reload
          </button>
        </div>
      </div>
    );
  }
}
