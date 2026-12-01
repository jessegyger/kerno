import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { Check, Copy, RefreshCw, Wifi, WifiOff } from 'lucide-react';
import { cssVar } from './theme';

interface LanEntry {
  name: string;
  url: string;
}

interface NetworkStatus {
  available: true;
  lanEnabled: boolean;
  port: number;
  activePort: number;
  localUrl: string;
  lanUrls: string[];
  lanEntries: LanEntry[];
}

export function NetworkSettingsPanel() {
  const [status, setStatus] = useState<NetworkStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  const [lanEnabled, setLanEnabled] = useState(true);
  const [portText, setPortText] = useState('5173');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/__kerno_network', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') ?? '';
      if (!res.ok || !contentType.includes('application/json')) {
        setUnavailable(true);
        setStatus(null);
        return;
      }
      const data = (await res.json()) as Partial<NetworkStatus>;
      if (!data.available) {
        setUnavailable(true);
        setStatus(null);
        return;
      }
      const lanUrls = Array.isArray(data.lanUrls) ? data.lanUrls : [];
      const lanEntries: LanEntry[] = Array.isArray(data.lanEntries)
        ? data.lanEntries
        : lanUrls.map((url) => ({ name: 'LAN', url }));
      const next: NetworkStatus = {
        available: true,
        lanEnabled: Boolean(data.lanEnabled),
        port: typeof data.port === 'number' ? data.port : 5173,
        activePort: typeof data.activePort === 'number' ? data.activePort : 5173,
        localUrl: typeof data.localUrl === 'string' ? data.localUrl : 'http://localhost:5173',
        lanUrls,
        lanEntries,
      };
      setStatus(next);
      setUnavailable(false);
      setLanEnabled(next.lanEnabled);
      setPortText(String(next.port));
    } catch {
      setUnavailable(true);
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const parsedPort = Number(portText.trim());
  const portValid = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;
  const dirty = status !== null && (lanEnabled !== status.lanEnabled || parsedPort !== status.port);

  const applyAndRestart = async () => {
    if (!status) return;
    if (!portValid) {
      setError('Port must be a whole number between 1024 and 65535.');
      return;
    }
    setSaving(true);
    setError(null);
    setMessage('Restarting local dev server…');
    try {
      const res = await fetch('/__kerno_network', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lanEnabled, port: parsedPort }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setSaving(false);
        setMessage(null);
        setError(data.error ?? 'Failed to update network settings.');
        return;
      }

      const targetPort = parsedPort;
      const host = window.location.hostname || 'localhost';
      const sameOrigin = Number(window.location.port || '80') === targetPort;
      const targetOrigin = `${window.location.protocol}//${host}:${targetPort}`;

      // Wait briefly for Vite server.restart() to rebind, then reconnect/reload.
      const startedAt = Date.now();
      const poll = async () => {
        if (Date.now() - startedAt > 12_000) {
          setSaving(false);
          setMessage(
            sameOrigin
              ? 'Server restarted. Refresh if needed.'
              : `Server restarted on port ${targetPort}. Open ${targetOrigin}`,
          );
          return;
        }
        try {
          if (sameOrigin) {
            const ping = await fetch('/__kerno_network', { cache: 'no-store' });
            if (ping.ok) {
              window.location.reload();
              return;
            }
          } else {
            await fetch(`${targetOrigin}/__kerno_network`, { mode: 'no-cors', cache: 'no-store' });
            window.location.href = `${targetOrigin}${window.location.pathname}${window.location.search}${window.location.hash}`;
            return;
          }
        } catch {
          // Still restarting
        }
        window.setTimeout(() => {
          void poll();
        }, 350);
      };
      window.setTimeout(() => {
        void poll();
      }, 500);
    } catch {
      setSaving(false);
      setMessage(null);
      setError('Could not reach the local dev server.');
    }
  };

  const copyUrl = async (url: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedUrl(url);
      window.setTimeout(() => setCopiedUrl((prev) => (prev === url ? null : prev)), 1500);
    } catch {
      // Fallback ignored
    }
  };

  if (loading) {
    return (
      <div style={cardStyle}>
        <div style={{ fontSize: 13, color: cssVar('text-muted') }}>Checking local server network status…</div>
      </div>
    );
  }

  if (unavailable || !status) {
    return (
      <div style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <Wifi size={16} style={{ color: cssVar('accent') }} />
          <div style={{ fontSize: 14, fontWeight: 600, color: cssVar('text') }}>Local Network Sharing</div>
        </div>
        <div style={{ fontSize: 13, color: cssVar('text-muted'), lineHeight: 1.5 }}>
          You&apos;re currently using the hosted web app. LAN broadcasting and port controls are available when
          running locally with <code style={codeStyle}>pnpm dev</code>.
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 640 }}>
      <div style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {status.lanEnabled ? (
              <Wifi size={18} style={{ color: '#34d399' }} />
            ) : (
              <WifiOff size={18} style={{ color: cssVar('text-muted') }} />
            )}
            <div>
              <div style={{ fontSize: 14, fontWeight: 600, color: cssVar('text') }}>
                Broadcast on local network (LAN)
              </div>
              <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2 }}>
                {status.lanEnabled
                  ? `Listening on 0.0.0.0:${status.activePort} — reachable from other devices on your Wi-Fi.`
                  : `Listening on 127.0.0.1:${status.activePort} — local machine only.`}
              </div>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={lanEnabled}
            aria-label="Broadcast on local network"
            disabled={saving}
            onClick={() => setLanEnabled((v) => !v)}
            style={{
              width: 44,
              height: 24,
              borderRadius: 999,
              border: `1px solid ${lanEnabled ? cssVar('accent-border') : cssVar('border-strong')}`,
              background: lanEnabled ? cssVar('accent') : cssVar('input-bg'),
              padding: 2,
              cursor: saving ? 'wait' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: lanEnabled ? 'flex-end' : 'flex-start',
              transition: 'background 140ms ease',
              flexShrink: 0,
            }}
          >
            <span
              style={{
                width: 18,
                height: 18,
                borderRadius: '50%',
                background: lanEnabled ? cssVar('accent-text') : cssVar('text-faint'),
              }}
            />
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginTop: 16,
            paddingTop: 14,
            borderTop: `1px solid ${cssVar('divider')}`,
          }}
        >
          <div>
            <div style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>Port</div>
            <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2 }}>
              Default is 5173 (1024–65535)
            </div>
          </div>
          <input
            type="number"
            min={1024}
            max={65535}
            step={1}
            value={portText}
            disabled={saving}
            onChange={(e) => setPortText(e.target.value)}
            aria-label="Local server port"
            style={{
              width: 104,
              height: 32,
              padding: '0 10px',
              borderRadius: 7,
              border: `1px solid ${portValid ? cssVar('border-strong') : cssVar('danger-border')}`,
              background: cssVar('input-bg'),
              color: cssVar('text'),
              fontSize: 13,
              fontFamily: 'ui-monospace, monospace',
              textAlign: 'right',
            }}
          />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 16 }}>
          <button
            type="button"
            disabled={saving || !portValid || !dirty}
            onClick={() => void applyAndRestart()}
            style={{
              height: 32,
              padding: '0 14px',
              borderRadius: 7,
              border: `1px solid ${dirty && portValid ? cssVar('accent-border') : cssVar('border')}`,
              background: dirty && portValid ? cssVar('accent') : cssVar('section-bg'),
              color: dirty && portValid ? cssVar('accent-text') : cssVar('text-muted'),
              fontSize: 12.5,
              fontWeight: 600,
              cursor: saving || !portValid || !dirty ? 'default' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <RefreshCw size={13} />
            <span>{saving ? 'Restarting…' : 'Apply & Restart'}</span>
          </button>

          {!dirty && !saving ? (
            <button
              type="button"
              onClick={() => void applyAndRestart()}
              style={{
                height: 32,
                padding: '0 12px',
                borderRadius: 7,
                border: `1px solid ${cssVar('border')}`,
                background: 'transparent',
                color: cssVar('text-muted'),
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              Restart Server
            </button>
          ) : null}
        </div>

        {message ? (
          <div style={{ marginTop: 10, fontSize: 12, color: cssVar('accent') }}>{message}</div>
        ) : null}
        {error ? (
          <div style={{ marginTop: 10, fontSize: 12, color: cssVar('danger') }}>{error}</div>
        ) : null}
      </div>

      {status.lanEnabled ? (
        <div style={cardStyle}>
          <div style={{ fontSize: 13, fontWeight: 600, color: cssVar('text'), marginBottom: 4 }}>
            Open on another device
          </div>
          <div style={{ fontSize: 12, color: cssVar('text-muted'), marginBottom: 10 }}>
            Open this address in a browser on your laptop or tablet on the same network:
          </div>
          {status.lanEntries.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {status.lanEntries.map(({ name, url }) => {
                const copied = copiedUrl === url;
                return (
                  <div
                    key={url}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '7px 10px',
                      borderRadius: 7,
                      background: cssVar('input-bg'),
                      border: `1px solid ${cssVar('border')}`,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: cssVar('text-muted'),
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: cssVar('section-bg'),
                          border: `1px solid ${cssVar('border')}`,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {name}
                      </span>
                      <code
                        style={{
                          fontFamily: 'ui-monospace, monospace',
                          fontSize: 12.5,
                          color: cssVar('text'),
                          userSelect: 'all',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {url}
                      </code>
                    </div>
                    <button
                      type="button"
                      onClick={() => void copyUrl(url)}
                      style={{
                        height: 26,
                        padding: '0 9px',
                        borderRadius: 6,
                        border: `1px solid ${copied ? cssVar('accent-border') : cssVar('border')}`,
                        background: copied ? cssVar('accent-soft') : 'transparent',
                        color: copied ? cssVar('accent') : cssVar('text-muted'),
                        fontSize: 11.5,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        flexShrink: 0,
                      }}
                    >
                      {copied ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copied ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: cssVar('text-muted') }}>
              No active LAN IPv4 address detected.
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

const cardStyle: CSSProperties = {
  padding: 16,
  borderRadius: 10,
  background: cssVar('section-bg'),
  border: `1px solid ${cssVar('border')}`,
};

const codeStyle: CSSProperties = {
  fontFamily: 'ui-monospace, monospace',
  fontSize: 12,
  padding: '1px 5px',
  borderRadius: 4,
  background: cssVar('input-bg'),
  border: `1px solid ${cssVar('border')}`,
};
