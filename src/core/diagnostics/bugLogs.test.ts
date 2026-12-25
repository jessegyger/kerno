import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearBugLogs,
  collectBugDiagnostics,
  getRecentBugLogs,
  getRecentToastLogs,
  parseBrowserFromUserAgent,
  parseOsFromUserAgent,
  recordBugLog,
  sanitizeLogText,
} from './bugLogs';

describe('bugLogs diagnostics & ring buffer', () => {
  beforeEach(() => {
    clearBugLogs();
  });

  it('redacts common API keys, Bearer tokens, and JWTs from log lines', () => {
    expect(sanitizeLogText('Authorization: Bearer super_secret_token_123456')).toContain('[REDACTED]');
    expect(sanitizeLogText('Authorization: Bearer super_secret_token_123456')).not.toContain('super_secret_token');

    expect(sanitizeLogText('Failed with sk-proj-abc1234567890xyz')).toBe('Failed with [REDACTED]');
    expect(sanitizeLogText('Key AIzaSyB1234567890abcdefghij')).toBe('Key [REDACTED]');
    expect(
      sanitizeLogText('Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc1234567890xyz'),
    ).toBe('Token [REDACTED_JWT]');
  });

  it('caps the log ring buffer and separates toasts from console/error logs', () => {
    for (let i = 0; i < 80; i += 1) {
      recordBugLog('error', `kernel error #${i}`);
    }
    for (let i = 0; i < 30; i += 1) {
      recordBugLog('toast', `toast #${i}`);
    }
    const logs = getRecentBugLogs();
    const toasts = getRecentToastLogs();
    expect(logs.length).toBe(60);
    expect(logs[0].message).toBe('kernel error #20');
    expect(logs[59].message).toBe('kernel error #79');
    expect(toasts.length).toBe(20);
    expect(toasts[0].message).toBe('toast #10');
  });

  it('parses common OS and browser strings cleanly', () => {
    expect(
      parseOsFromUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toBe('macOS 10.15.7');
    expect(
      parseBrowserFromUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      ),
    ).toBe('Chrome 131.0.0.0');
    expect(
      parseOsFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/130.0.0.0'),
    ).toBe('Windows 10/11');
    expect(
      parseBrowserFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/130.0.0.0'),
    ).toBe('Edge 130.0.0.0');
  });

  it('builds a structured diagnostics snapshot including CAD context and recent logs', () => {
    recordBugLog('warn', 'Fillet fallback used');
    recordBugLog('toast', '[error] Fillet radius too large');
    const snap = collectBugDiagnostics({
      appVersion: '0.1.999',
      kernelVersion: 'Kernos 0.6.95',
      geometryEpoch: 8,
      designName: 'Bracket',
      featureCount: 12,
      bodyCount: 2,
      sketchCount: 4,
      activeTool: 'solid.fillet',
      kernelStatus: 'ready',
      kernelError: null,
      kernelMemoryMb: 42.34,
      computeBackend: 'local',
      activeSketchId: null,
      featureIssues: [
        { id: 'f_1', name: 'Fillet1', type: 'solid.fillet', status: 'error', message: 'Radius 10mm too large' },
      ],
      recentPerf: [{ engine: 'kernel', op: 'Full Regen', ms: 123.45, detail: '12 feat' }],
    });

    expect(snap.appVersion).toBe('0.1.999');
    expect(snap.geometryEpoch).toBe(8);
    expect(snap.cad.designName).toBe('Bracket');
    expect(snap.cad.activeTool).toBe('solid.fillet');
    expect(snap.cad.kernelMemoryMb).toBe(42.3);
    expect(snap.cad.featureIssues).toHaveLength(1);
    expect(snap.recentLogs).toHaveLength(1);
    expect(snap.recentToasts).toHaveLength(1);
  });
});
