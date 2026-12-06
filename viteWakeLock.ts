import { spawn, type ChildProcess } from 'node:child_process';
import process from 'node:process';

export interface WakeLockHandle {
  /** Platform used for the lock, or null when unsupported / unavailable. */
  platform: NodeJS.Platform | null;
  /** True when a host-side inhibitor process is running. */
  active: boolean;
  release(): void;
}

function safeKill(child: ChildProcess | null): void {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32') {
      // Kill the whole PowerShell tree so SetThreadExecutionState is cleared.
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // Ignore
    }
  }
}

function windowsWakeLock(reason: string): WakeLockHandle {
  // Keep ES_SYSTEM_REQUIRED asserted from a dedicated PowerShell process.
  // Re-assert periodically; killing the process clears the continuous state.
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct REASON_CONTEXT {
  public uint Version;
  public uint Flags;
  [MarshalAs(UnmanagedType.LPWStr)]
  public string SimpleReasonString;
}
public static class KernoWakeLock {
  public const uint ES_CONTINUOUS = 0x80000000;
  public const uint ES_SYSTEM_REQUIRED = 0x00000001;
  public const uint ES_AWAYMODE_REQUIRED = 0x00000040;
  public const uint POWER_REQUEST_CONTEXT_VERSION = 0;
  public const uint POWER_REQUEST_CONTEXT_SIMPLE_STRING = 0x00000001;
  public const int PowerRequestSystemRequired = 1;
  public const int PowerRequestAwayModeRequired = 2;
  [DllImport("kernel32.dll")]
  public static extern uint SetThreadExecutionState(uint esFlags);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr PowerCreateRequest(ref REASON_CONTEXT Context);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool PowerSetRequest(IntPtr PowerRequestHandle, int RequestType);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool PowerClearRequest(IntPtr PowerRequestHandle, int RequestType);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);
}
"@
$flags = [KernoWakeLock]::ES_CONTINUOUS -bor [KernoWakeLock]::ES_SYSTEM_REQUIRED -bor [KernoWakeLock]::ES_AWAYMODE_REQUIRED
[void][KernoWakeLock]::SetThreadExecutionState($flags)
$ctx = New-Object REASON_CONTEXT
$ctx.Version = [KernoWakeLock]::POWER_REQUEST_CONTEXT_VERSION
$ctx.Flags = [KernoWakeLock]::POWER_REQUEST_CONTEXT_SIMPLE_STRING
$ctx.SimpleReasonString = "${reason.replace(/"/g, '')}"
$req = [KernoWakeLock]::PowerCreateRequest([ref]$ctx)
if ($req -ne [IntPtr]::Zero -and $req -ne [IntPtr](-1)) {
  [void][KernoWakeLock]::PowerSetRequest($req, [KernoWakeLock]::PowerRequestSystemRequired)
  [void][KernoWakeLock]::PowerSetRequest($req, [KernoWakeLock]::PowerRequestAwayModeRequired)
}
Write-Output "kerno-wake-lock:active:${reason.replace(/"/g, '')}"
try {
  while ($true) {
    Start-Sleep -Seconds 30
    [void][KernoWakeLock]::SetThreadExecutionState($flags)
  }
} finally {
  if ($req -ne [IntPtr]::Zero -and $req -ne [IntPtr](-1)) {
    [void][KernoWakeLock]::PowerClearRequest($req, [KernoWakeLock]::PowerRequestSystemRequired)
    [void][KernoWakeLock]::PowerClearRequest($req, [KernoWakeLock]::PowerRequestAwayModeRequired)
    [void][KernoWakeLock]::CloseHandle($req)
  }
  [void][KernoWakeLock]::SetThreadExecutionState([KernoWakeLock]::ES_CONTINUOUS)
}
`.trim();

  let child: ChildProcess | null = null;
  try {
    child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
  } catch {
    return { platform: 'win32', active: false, release() {} };
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    safeKill(child);
    child = null;
  };
  child.on('exit', () => {
    if (!released) {
      released = true;
      child = null;
    }
  });
  return {
    platform: 'win32',
    get active() {
      return Boolean(child && !child.killed && !released);
    },
    release,
  };
}

function macWakeLock(reason: string): WakeLockHandle {
  let child: ChildProcess | null = null;
  try {
    // -d display, -i idle sleep, -m disk sleep, -s system sleep
    child = spawn('caffeinate', ['-dims', '-w', String(process.pid)], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch {
    return { platform: 'darwin', active: false, release() {} };
  }
  void reason;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    safeKill(child);
    child = null;
  };
  child.on('exit', () => {
    if (!released) {
      released = true;
      child = null;
    }
  });
  child.on('error', () => {
    release();
  });
  return {
    platform: 'darwin',
    get active() {
      return Boolean(child && !child.killed && !released);
    },
    release,
  };
}

function linuxWakeLock(reason: string): WakeLockHandle {
  let child: ChildProcess | null = null;
  try {
    child = spawn(
      'systemd-inhibit',
      [
        `--what=idle:sleep`,
        `--who=Kerno`,
        `--why=${reason}`,
        '--mode=block',
        'sleep',
        'infinity',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
  } catch {
    return { platform: 'linux', active: false, release() {} };
  }

  let released = false;
  let failed = false;
  child.stderr?.on('data', () => {
    // systemd-inhibit missing / denied → treat as inactive
    failed = true;
  });
  child.on('error', () => {
    failed = true;
    release();
  });
  child.on('exit', (code) => {
    if (code && code !== 0) failed = true;
    if (!released) {
      released = true;
      child = null;
    }
  });

  const release = () => {
    if (released) return;
    released = true;
    safeKill(child);
    child = null;
  };

  return {
    platform: 'linux',
    get active() {
      return Boolean(child && !child.killed && !released && !failed);
    },
    release,
  };
}

/**
 * Prevent the host machine from sleeping while Kerno is broadcasting on LAN.
 * Uses OS-native inhibitors (not the browser Screen Wake Lock API).
 * Always safe to call: returns an inactive handle when unsupported.
 */
export function acquireHostWakeLock(reason = 'Kerno LAN server'): WakeLockHandle {
  const platform = process.platform;
  if (platform === 'win32') return windowsWakeLock(reason);
  if (platform === 'darwin') return macWakeLock(reason);
  if (platform === 'linux') return linuxWakeLock(reason);
  return { platform: null, active: false, release() {} };
}
