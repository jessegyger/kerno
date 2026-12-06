import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { Check, Copy, Cpu, Laptop, Lock, RefreshCw, Server, ShieldAlert, Wifi, WifiOff } from 'lucide-react';
import { cssVar } from './theme';
import { useKernelStore } from '../kernel/client';
import { isLoopbackHostname } from '../kernel/remoteWorker';

interface LanEntry {
  name: string;
  url: string;
}

interface NetworkStatus {
  available: true;
  lanEnabled: boolean;
  httpsEnabled: boolean;
  remoteComputeEnabled: boolean;
  keepHostAwake: boolean;
  wakeLockActive: boolean;
  wakeLockPlatform: string | null;
  remoteComputeClients: number;
  hostName: string;
  hostCpuCores: number;
  hostPlatform: string;
  protocol: 'http' | 'https';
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
  const [httpsEnabled, setHttpsEnabled] = useState(false);
  const [portText, setPortText] = useState('5173');
  const [saving, setSaving] = useState(false);
  const [computeBusy, setComputeBusy] = useState(false);
  const [wakeBusy, setWakeBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const computeModePref = useKernelStore((s) => s.computeModePref);
  const computeBackend = useKernelStore((s) => s.computeBackend);
  const computeFallbackReason = useKernelStore((s) => s.computeFallbackReason);
  const setComputeMode = useKernelStore((s) => s.setComputeMode);
  const setComputeHostName = useKernelStore((s) => s.setComputeHostName);

  const onHostMachine = isLoopbackHostname();

  const applyStatusResponse = useCallback(
    (data: Partial<NetworkStatus>) => {
      const lanUrls = Array.isArray(data.lanUrls) ? data.lanUrls : [];
      const lanEntries: LanEntry[] = Array.isArray(data.lanEntries)
        ? data.lanEntries
        : lanUrls.map((url) => ({ name: 'LAN', url }));
      const hostName = typeof data.hostName === 'string' && data.hostName.trim() ? data.hostName.trim() : 'Host PC';
      const next: NetworkStatus = {
        available: true,
        lanEnabled: Boolean(data.lanEnabled),
        httpsEnabled: Boolean(data.httpsEnabled),
        remoteComputeEnabled: Boolean(data.remoteComputeEnabled),
        keepHostAwake: typeof data.keepHostAwake === 'boolean' ? data.keepHostAwake : true,
        wakeLockActive: Boolean(data.wakeLockActive),
        wakeLockPlatform: typeof data.wakeLockPlatform === 'string' ? data.wakeLockPlatform : null,
        remoteComputeClients: typeof data.remoteComputeClients === 'number' ? data.remoteComputeClients : 0,
        hostName,
        hostCpuCores: typeof data.hostCpuCores === 'number' && data.hostCpuCores > 0 ? data.hostCpuCores : 4,
        hostPlatform: typeof data.hostPlatform === 'string' ? data.hostPlatform : 'unknown',
        protocol: data.httpsEnabled ? 'https' : 'http',
        port: typeof data.port === 'number' ? data.port : 5173,
        activePort: typeof data.activePort === 'number' ? data.activePort : 5173,
        localUrl: typeof data.localUrl === 'string' ? data.localUrl : 'http://localhost:5173',
        lanUrls,
        lanEntries,
      };
      setStatus(next);
      setUnavailable(false);
      setLanEnabled(next.lanEnabled);
      setHttpsEnabled(next.httpsEnabled);
      setPortText(String(next.port));
      setComputeHostName(hostName);
    },
    [setComputeHostName],
  );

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
      applyStatusResponse(data);
    } catch {
      setUnavailable(true);
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, [applyStatusResponse]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const parsedPort = Number(portText.trim());
  const portValid = Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535;
  const dirty =
    status !== null &&
    (lanEnabled !== status.lanEnabled || httpsEnabled !== status.httpsEnabled || parsedPort !== status.port);

  /** Live toggle for Host Compute Sharing — applies immediately on the host PC with zero restart. */
  const toggleHostComputeSharing = async (nextEnabled: boolean): Promise<boolean> => {
    if (!status) return false;
    setComputeBusy(true);
    setError(null);
    try {
      const res = await fetch('/__kerno_network', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remoteComputeEnabled: nextEnabled }),
      });
      const data = (await res.json()) as Partial<NetworkStatus> & { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? 'Failed to update host compute sharing.');
        return false;
      }
      applyStatusResponse(data);
      return true;
    } catch {
      setError('Could not reach the host server.');
      return false;
    } finally {
      setComputeBusy(false);
    }
  };

  /** Live toggle for Keep Host PC Awake — applies immediately with zero restart. */
  const toggleKeepHostAwake = async (nextEnabled: boolean): Promise<void> => {
    if (!status) return;
    setWakeBusy(true);
    setError(null);
    try {
      const res = await fetch('/__kerno_network', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepHostAwake: nextEnabled }),
      });
      const data = (await res.json()) as Partial<NetworkStatus> & { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? 'Failed to update host wake lock.');
        return;
      }
      applyStatusResponse(data);
    } catch {
      setError('Could not reach the host server.');
    } finally {
      setWakeBusy(false);
    }
  };

  /** Choose Onboard vs Host PC compute for THIS browser/device. */
  const selectDeviceCompute = async (mode: 'local' | 'remote') => {
    if (!status) return;
    setError(null);
    if (mode === 'local') {
      setComputeMode('local', status.hostName);
      window.setTimeout(() => {
        void loadStatus();
      }, 300);
      return;
    }
    // If host sharing is currently off, enable it automatically on the host PC (no restart needed)
    // so you never have to walk upstairs or flip two switches.
    if (!status.remoteComputeEnabled) {
      const ok = await toggleHostComputeSharing(true);
      if (!ok) return;
    }
    setComputeMode('remote', status.hostName);
    window.setTimeout(() => {
      void loadStatus();
    }, 500);
  };

  const applyAndRestart = async (forceRestart = false) => {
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
        body: JSON.stringify({
          lanEnabled,
          httpsEnabled,
          port: parsedPort,
          ...(forceRestart ? { forceRestart: true } : {}),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setSaving(false);
        setMessage(null);
        setError(data.error ?? 'Failed to update network settings.');
        return;
      }

      const targetPort = parsedPort;
      const targetProtocol = httpsEnabled ? 'https:' : 'http:';
      const currentHost = window.location.hostname || 'localhost';
      const isLoopback = isLoopbackHostname(currentHost);

      if (!lanEnabled && !isLoopback) {
        const localTarget = `${targetProtocol}//localhost:${targetPort}`;
        setSaving(false);
        setMessage(
          `LAN sharing turned off. On the host computer, open ${localTarget}. Remote devices can no longer reach ${currentHost}.`,
        );
        return;
      }

      const host = currentHost;
      const currentPort = Number(window.location.port || (window.location.protocol === 'https:' ? '443' : '80'));
      const sameProtocol = window.location.protocol === targetProtocol;
      const sameOrigin = sameProtocol && currentPort === targetPort;
      const targetOrigin = `${targetProtocol}//${host}:${targetPort}`;
      const targetUrl = `${targetOrigin}${window.location.pathname}${window.location.search}${window.location.hash}`;

      if (!sameProtocol && httpsEnabled) {
        setMessage(`Switching to ${targetOrigin}…`);
        window.setTimeout(() => {
          window.location.href = targetUrl;
        }, 1800);
        return;
      }

      if (!sameProtocol) {
        setMessage(`Switching to ${targetOrigin}…`);
      }

      const startedAt = Date.now();
      const poll = async () => {
        if (Date.now() - startedAt > 12_000) {
          if (!sameProtocol) {
            window.location.href = targetUrl;
            return;
          }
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
            window.location.href = targetUrl;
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
      }, 600);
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
          You&apos;re currently using the hosted web app. LAN broadcasting, HTTPS, and remote host compute are
          available when running locally with <code style={codeStyle}>pnpm dev</code>.
        </div>
      </div>
    );
  }

  const usingRemote = computeBackend === 'remote';
  const wantsRemote = computeModePref === 'remote';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 640 }}>
      {/* Card 1: Per-Device Compute Choice (saved in this browser only) */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Laptop size={16} style={{ color: cssVar('accent'), flexShrink: 0 }} />
            <div style={{ fontSize: 14, fontWeight: 600, color: cssVar('text') }}>
              This Device — Kernel Compute
            </div>
          </div>
          <span
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: '2px 8px',
              borderRadius: 999,
              border: `1px solid ${onHostMachine ? cssVar('border') : cssVar('accent-border')}`,
              background: onHostMachine ? cssVar('input-bg') : cssVar('accent-soft'),
              color: onHostMachine ? cssVar('text-muted') : cssVar('accent'),
              whiteSpace: 'nowrap',
            }}
          >
            {onHostMachine ? 'On Host PC' : 'Remote Device (LAN)'}
          </span>
        </div>

        <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 4, lineHeight: 1.45 }}>
          {onHostMachine ? (
            <>
              You are sitting directly on <strong style={{ color: cssVar('text') }}>{status.hostName}</strong>.
              Onboard browser compute already uses this computer&apos;s CPU at full speed.
            </>
          ) : (
            <>
              Saved for <strong style={{ color: cssVar('text') }}>this device only</strong>. Choose whether 3D CAD
              rebuilds run locally on this device or offload over LAN to{' '}
              <strong style={{ color: cssVar('text') }}>{status.hostName}</strong> ({status.hostCpuCores} cores).
            </>
          )}
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: 10,
            marginTop: 12,
          }}
        >
          <button
            type="button"
            disabled={computeBusy}
            onClick={() => void selectDeviceCompute('local')}
            style={{
              textAlign: 'left',
              padding: '10px 12px',
              borderRadius: 8,
              border: `1px solid ${!wantsRemote ? cssVar('accent-border') : cssVar('border')}`,
              background: !wantsRemote ? cssVar('accent-soft') : cssVar('input-bg'),
              cursor: computeBusy ? 'wait' : 'pointer',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: cssVar('text') }}>
                Onboard (This Device)
              </span>
              {!wantsRemote ? <Check size={14} style={{ color: cssVar('accent') }} /> : null}
            </div>
            <span style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.35 }}>
              Runs SMLib WebAssembly locally in this browser.
            </span>
          </button>

          <button
            type="button"
            disabled={computeBusy}
            onClick={() => void selectDeviceCompute('remote')}
            style={{
              textAlign: 'left',
              padding: '10px 12px',
              borderRadius: 8,
              border: `1px solid ${wantsRemote ? cssVar('accent-border') : cssVar('border')}`,
              background: wantsRemote ? cssVar('accent-soft') : cssVar('input-bg'),
              cursor: computeBusy ? 'wait' : 'pointer',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: cssVar('text') }}>
                Host PC ({status.hostName})
              </span>
              {wantsRemote ? <Check size={14} style={{ color: cssVar('accent') }} /> : null}
            </div>
            <span style={{ fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.35 }}>
              {status.remoteComputeEnabled
                ? `Offload to ${status.hostName} (${status.hostCpuCores} cores) over LAN.`
                : `Turns on sharing on ${status.hostName} & offloads compute.`}
            </span>
          </button>
        </div>

        <div
          style={{
            marginTop: 10,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            fontSize: 12,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, color: cssVar('text-muted') }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: usingRemote ? '#34d399' : cssVar('text-faint'),
                flexShrink: 0,
              }}
            />
            <span>
              {usingRemote
                ? `Active: Offloading 3D compute to ${status.hostName}`
                : 'Active: Running locally on this device'}
            </span>
          </div>
          {wantsRemote && !usingRemote ? (
            <button
              type="button"
              disabled={computeBusy}
              onClick={() => void selectDeviceCompute('remote')}
              style={{
                height: 24,
                padding: '0 9px',
                borderRadius: 6,
                border: `1px solid ${cssVar('accent-border')}`,
                background: cssVar('accent-soft'),
                color: cssVar('accent'),
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Reconnect Host PC
            </button>
          ) : null}
        </div>

        {computeFallbackReason ? (
          <div
            style={{
              marginTop: 8,
              padding: '7px 10px',
              borderRadius: 7,
              background: cssVar('input-bg'),
              border: `1px solid ${cssVar('border-strong')}`,
              fontSize: 11.5,
              color: cssVar('text-muted'),
            }}
          >
            {computeFallbackReason}
          </div>
        ) : null}
      </div>

      {/* Card 2: Host Server Settings (controls the upstairs PC from anywhere on LAN) */}
      <div style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
          <Server size={16} style={{ color: cssVar('accent'), flexShrink: 0 }} />
          <div style={{ fontSize: 14, fontWeight: 600, color: cssVar('text') }}>
            Host Server ({status.hostName})
          </div>
        </div>
        <div style={{ fontSize: 12, color: cssVar('text-muted'), marginBottom: 14, lineHeight: 1.45 }}>
          Controls the computer running Kerno. You can toggle these right from your laptop or tablet without walking
          over to the host PC.
        </div>

        {/* Live Host Compute Sharing toggle (no restart required) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingBottom: 14,
            borderBottom: `1px solid ${cssVar('divider')}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Cpu
              size={17}
              style={{ color: status.remoteComputeEnabled ? '#34d399' : cssVar('text-muted'), flexShrink: 0 }}
            />
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: cssVar('text') }}>
                Share Host CPU for Remote Compute
              </div>
              <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2 }}>
                {status.remoteComputeEnabled
                  ? `Active on ${status.hostName} (${status.hostCpuCores} cores) · ${status.remoteComputeClients} remote ${status.remoteComputeClients === 1 ? 'device' : 'devices'} connected. Applies instantly.`
                  : `Off — allow laptops & tablets on your LAN to offload 3D rebuilds to ${status.hostName}. Applies instantly (no restart).`}
              </div>
            </div>
          </div>

          <ToggleSwitch
            checked={status.remoteComputeEnabled}
            disabled={computeBusy || saving}
            label="Share Host CPU for Remote Compute"
            onChange={() => void toggleHostComputeSharing(!status.remoteComputeEnabled)}
          />
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            marginTop: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {status.lanEnabled ? (
              <Wifi size={18} style={{ color: '#34d399', flexShrink: 0 }} />
            ) : (
              <WifiOff size={18} style={{ color: cssVar('text-muted'), flexShrink: 0 }} />
            )}
            <div>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: cssVar('text') }}>
                Broadcast on local network (LAN)
              </div>
              <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2 }}>
                {status.lanEnabled
                  ? `Listening on 0.0.0.0:${status.activePort} — reachable from other devices on your Wi-Fi. Host stays awake while LAN is on.`
                  : `Listening on 127.0.0.1:${status.activePort} — local machine only.`}
              </div>
            </div>
          </div>

          <ToggleSwitch
            checked={lanEnabled}
            disabled={saving}
            label="Broadcast on local network"
            onChange={() => setLanEnabled((v) => !v)}
          />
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
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Lock
              size={16}
              style={{ color: httpsEnabled ? '#34d399' : cssVar('text-muted'), flexShrink: 0 }}
            />
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: cssVar('text') }}>
                Enable HTTPS (local self-signed cert)
              </div>
              <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 2 }}>
                Required by browsers so laptops &amp; tablets on your LAN can save designs and thumbnails locally.
                When on, plain http:// still answers with a short page that points you to the https:// URL.
              </div>
            </div>
          </div>

          <ToggleSwitch
            checked={httpsEnabled}
            disabled={saving}
            label="Enable HTTPS"
            onChange={() => setHttpsEnabled((v) => !v)}
          />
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
            onClick={() => void applyAndRestart(false)}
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
              onClick={() => void applyAndRestart(true)}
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

      {/* Card 3: Open on another device */}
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

          {status.httpsEnabled ? (
            <div style={{ marginTop: 10, fontSize: 11.5, color: cssVar('text-muted'), lineHeight: 1.45 }}>
              First visit on a new device will show a browser warning for the local self-signed certificate — click{' '}
              <strong style={{ color: cssVar('text') }}>Advanced → Proceed</strong> once to enable full local storage
              and thumbnails.
            </div>
          ) : (
            <div
              style={{
                marginTop: 10,
                padding: '8px 10px',
                borderRadius: 7,
                background: cssVar('accent-soft'),
                border: `1px solid ${cssVar('accent-border')}`,
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                fontSize: 11.5,
                color: cssVar('text'),
                lineHeight: 1.45,
              }}
            >
              <ShieldAlert size={14} style={{ color: cssVar('accent'), flexShrink: 0, marginTop: 1 }} />
              <span>
                Browsers disable local storage (OPFS) &amp; thumbnails on plain <code style={codeStyle}>http://</code>{' '}
                LAN addresses. Turn on <strong>Enable HTTPS</strong> above and click <strong>Apply &amp; Restart</strong>{' '}
                for full saving on other devices.
              </span>
            </div>
          )}
        </div>
      ) : null}

      <div style={cardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 14, fontWeight: 600, color: cssVar('text') }}>Keep Host PC Awake</span>
              <span
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  padding: '2px 7px',
                  borderRadius: 999,
                  background: status.wakeLockActive ? cssVar('accent-soft') : cssVar('input-bg'),
                  border: `1px solid ${status.wakeLockActive ? cssVar('accent-border') : cssVar('border')}`,
                  color: status.wakeLockActive ? cssVar('accent') : cssVar('text-muted'),
                }}
              >
                {status.wakeLockActive ? 'Active' : status.keepHostAwake ? 'Starting…' : 'Off'}
              </span>
            </div>
            <div style={{ fontSize: 12, color: cssVar('text-muted'), marginTop: 4, lineHeight: 1.45 }}>
              Prevents <strong style={{ color: cssVar('text') }}>{status.hostName}</strong> from sleeping while Kerno is
              serving your LAN devices or running Fusion Bridge / remote compute. Uses Windows PowerRequest +
              SetThreadExecutionState (applies immediately, no restart).
            </div>
          </div>
          <ToggleSwitch
            checked={status.keepHostAwake}
            disabled={wakeBusy}
            label="Keep Host PC Awake"
            onChange={() => void toggleKeepHostAwake(!status.keepHostAwake)}
          />
        </div>
      </div>
    </div>
  );
}

function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  label: string;
  onChange: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      style={{
        width: 44,
        height: 24,
        borderRadius: 999,
        border: `1px solid ${checked ? cssVar('accent-border') : cssVar('border-strong')}`,
        background: checked ? cssVar('accent') : cssVar('input-bg'),
        padding: 2,
        cursor: disabled ? 'wait' : 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        transition: 'background 140ms ease',
        flexShrink: 0,
      }}
    >
      <span
        style={{
          width: 18,
          height: 18,
          borderRadius: '50%',
          background: checked ? cssVar('accent-text') : cssVar('text-faint'),
        }}
      />
    </button>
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
