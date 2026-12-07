/**
 * Gates browser fetches to Fusion Bridge / other private-network endpoints.
 *
 * Public origins (https://mycad.space) must not touch 127.0.0.1 or LAN hosts until
 * the user explicitly connects — otherwise Chrome/Safari prompt for Local Network /
 * "access to other apps on this device" on every cold load.
 *
 * Loopback pages (localhost Vite) never need the gate: same-machine fetches do not
 * trigger that permission, and Sketch Walker still needs the bridge fallback there.
 */

type Listener = () => void;

let sessionAllowed = false;
const listeners = new Set<Listener>();
/** Test override for page hostname (null = read from window / treat as loopback). */
let hostnameOverride: string | null = null;

export function isLoopbackPageHostname(hostname: string | undefined | null): boolean {
  if (!hostname) return true;
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

export function isLoopbackPage(): boolean {
  if (hostnameOverride !== null) return isLoopbackPageHostname(hostnameOverride);
  if (typeof window === 'undefined') return true;
  return isLoopbackPageHostname(window.location?.hostname);
}

/** True after Connect (or when the page itself is loopback). */
export function isLocalBridgeAccessAllowed(): boolean {
  return sessionAllowed || isLoopbackPage();
}

/** Call from an explicit user action (Fusion Bridge Connect, etc.). */
export function allowLocalBridgeAccess(): void {
  if (sessionAllowed) return;
  sessionAllowed = true;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Listeners must not break Connect.
    }
  }
}

export function onLocalBridgeAccessAllowed(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Absolute URL that would trigger Local Network Access from a public page. */
export function isPrivateNetworkBridgeUrl(url: string): boolean {
  const trimmed = url.trim();
  // Same-origin relative paths never leave the page origin — not a private-network probe.
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    // Same-origin absolute URLs (e.g. LAN Vite proxy `https://10.x.x.x:5173/__kerno_fusion_bridge`)
    // stay on the page's own origin and never trigger browser Local Network Access prompts.
    if (
      hostnameOverride === null &&
      typeof window !== 'undefined' &&
      window.location?.origin &&
      parsed.origin === window.location.origin
    ) {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (isLoopbackPageHostname(host)) return true;
    if (host.endsWith('.local')) return true;
    // IPv4 private / link-local
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
    if (m) {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (a === 10) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 169 && b === 254) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Test-only: clear the session opt-in and hostname override. */
export function resetLocalBridgeAccessForTests(): void {
  sessionAllowed = false;
  hostnameOverride = null;
}

/** Test-only: pretend the page is hosted on this hostname. */
export function setPageHostnameForTests(hostname: string | null): void {
  hostnameOverride = hostname;
}
